"""
api/main.py — Backend FastAPI para importação de PDFs do Banco Inter no Finance Inter.

Execução (na raiz do projeto):
  python -m uvicorn api.main:app --reload --host 127.0.0.1 --port 8000
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

import pdfplumber
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

try:
    from dotenv import load_dotenv

    ROOT_DIR = Path(__file__).resolve().parent.parent
    load_dotenv(ROOT_DIR / ".env")
    load_dotenv()
except ImportError:
    pass


# ---------- Configuração (.env) ----------
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_SERVICE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_SECRET_KEY")
    or os.getenv("SUPABASE_KEY")
    or ""
)
SUPABASE_ANON_KEY = (
    os.getenv("SUPABASE_ANON_KEY")
    or os.getenv("SUPABASE_PUBLISHABLE_KEY")
    or ""
)
INTER_PDF_PASSWORD = os.getenv("INTER_PDF_PASSWORD", "")
ALLOWED_USER_ID = os.getenv("SUPABASE_USER_ID", "").strip()

_default_origins = [
    "http://localhost:5500",
    "http://127.0.0.1:5500",
]
_env_origins = [
    o.strip() for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()
]
ALLOWED_ORIGINS = list(dict.fromkeys(_default_origins + _env_origins))


app = FastAPI(title="Finance Inter API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

# ---------- Normalização e regex do Banco Inter ----------
MESES = {
    "JANEIRO": 1, "FEVEREIRO": 2, "MARCO": 3, "ABRIL": 4,
    "MAIO": 5, "JUNHO": 6, "JULHO": 7, "AGOSTO": 8,
    "SETEMBRO": 9, "OUTUBRO": 10, "NOVEMBRO": 11, "DEZEMBRO": 12,
}

RE_DATE = re.compile(
    r"^(\d{1,2})\s+de\s+([A-Za-zÀ-ÿ]+)\s+de\s+(\d{4})\s+"
    r"Saldo\s+do\s+dia:?\s*(?P<s1>[-+]?)\s*R\$\s*(?P<s2>[-+]?)\s*(?P<val>[\d.]+,\d{2})",
    re.I,
)

RE_TX = re.compile(
    r'^(?P<op>[^:]+):\s*"?(?P<desc>.+?)"?\s+'
    r"(?P<s1>[-+]?)\s*R\$\s*(?P<s2>[-+]?)\s*(?P<val>[\d.]+,\d{2})"
    r"(?:\s+[-+]?\s*R\$\s*[-+]?\s*[\d.]+,\d{2})?$"
)

PREFIXOS = re.compile(r"\b(MP|PTY|ZIG|DL|PAG|EC)\b[\s*]*")
PREFIXO_DOC = re.compile(r"^\d{6,}")
NAO_ALFANUM = re.compile(r"[^A-Z0-9]+")

SKIP_PREFIXES = (
    "SALDO ", "SALDO:", "TOTAL ", "BLOQUEAD", "LIMITE", "PERIODO",
    "SAC ", "OUVIDORIA", "CENTRAL", "CNPJ", "CPF", "AGENCIA", "CONTA",
    "SOLICITADO", "EMITIDO", "ATUALIZADO", "PAGINA", "EXTRATO", "OLA,",
)

IN_OP_HINTS = (
    "RECEBID", "ESTORN", "RESGAT", "RENDIMENT", "CREDITO",
    "CASHBACK", "DEVOLUC", "SALARIO", "DEPOSIT", "REEMBOLSO", "BONUS",
)
OUT_OP_HINTS = (
    "ENVIAD", "PAGAMENT", "DEBITO", "COMPRA", "SAQUE",
    "APLICAC", "TARIFA", "IOF", "JUROS",
)


def norm(text: Any) -> str:
    if text is None:
        return ""
    s = "".join(
        c for c in unicodedata.normalize("NFKD", str(text))
        if not unicodedata.combining(c)
    )
    return re.sub(r"\s+", " ", s).strip().upper()


def clean_merchant(raw: str) -> str:
    t = re.sub(r"^No\s+estabelecimento\s+", "", str(raw).strip(), flags=re.I)
    t = re.sub(r"^Cp\s*:\s*\d+\s*-\s*", "", t, flags=re.I)
    return norm(t)


def canonical_key(text: str) -> str:
    cleaned = PREFIXO_DOC.sub("", PREFIXOS.sub(" ", norm(text)))
    return NAO_ALFANUM.sub("", cleaned)[:24] or "SEMNOME"


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def to_cents(val_br: str) -> int:
    dec = Decimal(val_br.replace(".", "").replace(",", "."))
    return int((dec * 100).to_integral_value())


def week_start_iso(d: date) -> str:
    return (d - timedelta(days=d.weekday())).isoformat()


def infer_payment_method(op_norm: str) -> str:
    if "PIX" in op_norm:
        return "PIX"
    if "BOLETO" in op_norm:
        return "BOLETO"
    return "DEBITO"


def infer_direction(sign: str, op_norm: str) -> str:
    if sign == "-":
        return "OUT"
    if sign == "+":
        return "IN"
    if any(h in op_norm for h in IN_OP_HINTS):
        return "IN"
    if any(h in op_norm for h in OUT_OP_HINTS):
        return "OUT"
    return "IN"


# ---------- Cliente Supabase REST ----------
def _sb_request(
    method: str,
    path: str,
    *,
    token: str,
    apikey: str,
    params: list[tuple[str, str]] | None = None,
    payload: Any = None,
    prefer: str | None = None,
) -> Any:
    if not SUPABASE_URL:
        raise HTTPException(500, "SUPABASE_URL não configurada no .env do servidor.")
    url = f"{SUPABASE_URL}{path}"
    if params:
        url = f"{url}?{urllib.parse.urlencode(params, doseq=True)}"

    headers = {
        "apikey": apikey,
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if prefer:
        headers["Prefer"] = prefer

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise HTTPException(exc.code, f"Supabase {method} {path}: {body}") from exc


def verify_supabase_jwt(authorization: str) -> tuple[str, str]:
    if not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Token JWT ausente (header Authorization: Bearer ...).")
    user_jwt = authorization.split(" ", 1)[1].strip()
    apikey = SUPABASE_ANON_KEY or SUPABASE_SERVICE_KEY
    if not apikey:
        raise HTTPException(
            500,
            "Configure SUPABASE_ANON_KEY (ou SUPABASE_SERVICE_ROLE_KEY) no .env.",
        )

    user = _sb_request("GET", "/auth/v1/user", token=user_jwt, apikey=apikey)
    uid = (user or {}).get("id")
    if not uid:
        raise HTTPException(401, "Sessão Supabase inválida ou expirada.")
    if ALLOWED_USER_ID and uid != ALLOWED_USER_ID:
        raise HTTPException(403, "Usuário não autorizado para esta API.")
    return uid, user_jwt


def db_auth_headers(user_jwt: str) -> tuple[str, str]:
    if SUPABASE_SERVICE_KEY:
        return SUPABASE_SERVICE_KEY, SUPABASE_SERVICE_KEY
    return user_jwt, SUPABASE_ANON_KEY


# ---------- Parser do Extrato PDF Banco Inter ----------
def _open_pdf(path: str, pdf_password: str):
    candidates = [""]
    if pdf_password:
        candidates.append(pdf_password)
    last_err: Exception | None = None
    for pwd in candidates:
        try:
            pdf = pdfplumber.open(path, password=pwd)
            _ = len(pdf.pages)
            return pdf
        except Exception as exc:
            last_err = exc
    raise HTTPException(
        400,
        "Não foi possível abrir o PDF (pode estar protegido por senha). "
        f"Configure INTER_PDF_PASSWORD no .env. Detalhe: {last_err}",
    )


def parse_inter_lines(pages_text: list[str], source_file: str) -> dict[str, Any]:
    txs: list[dict[str, Any]] = []
    daily_bal_map: dict[date, int] = {}
    unmatched: list[str] = []
    seq_per_day: dict[date, int] = {}

    cur_date: date | None = None
    in_tx_section = False

    for page_idx, text in enumerate(pages_text, start=1):
        for raw_line in (text or "").splitlines():
            line = re.sub(r"\s+", " ", raw_line.replace("\xa0", " ")).strip()
            if not line:
                continue

            md = RE_DATE.match(line)
            if md:
                mes_num = MESES.get(norm(md.group(2)))
                if mes_num:
                    in_tx_section = True
                    cur_date = date(int(md.group(3)), mes_num, int(md.group(1)))
                    b_sign = md.group("s1") or md.group("s2")
                    b_cents = to_cents(md.group("val")) * (-1 if b_sign == "-" else 1)
                    daily_bal_map.setdefault(cur_date, b_cents)
                    continue

            if not in_tx_section or cur_date is None:
                continue

            if norm(line).startswith(SKIP_PREFIXES):
                continue

            mt = RE_TX.match(line)
            if not mt:
                if "R$" in line:
                    unmatched.append(f"p{page_idx} ({cur_date.isoformat()}): {line}")
                continue

            op_norm = norm(mt.group("op"))
            raw_desc = mt.group("desc").strip()
            cm = clean_merchant(raw_desc)
            canon = canonical_key(cm)
            sign = mt.group("s1") or mt.group("s2")
            direction = infer_direction(sign, op_norm)
            abs_cents = to_cents(mt.group("val"))
            amount_cents = -abs_cents if direction == "OUT" else abs_cents

            seq = seq_per_day.get(cur_date, 0) + 1
            seq_per_day[cur_date] = seq

            txs.append({
                "tx_date": cur_date.isoformat(),
                "week_start": week_start_iso(cur_date),
                "amount_cents": amount_cents,
                "direction": direction,
                "operation_type": op_norm,
                "raw_description": raw_desc,
                "clean_merchant": cm,
                "canonical_key": canon,
                "source_file": source_file,
                "source_page": page_idx,
                "seq_in_day": seq,
                "tx_hash_exato": sha256_hex(
                    f"{cur_date.isoformat()}|{amount_cents}|{op_norm}|{raw_desc}|{seq}"
                ),
                "tx_hash_flexivel": sha256_hex(
                    f"{cur_date.isoformat()}|{amount_cents}|{direction}|{canon}"
                ),
                "payment_method": infer_payment_method(op_norm),
            })

    sum_by_day: dict[str, int] = {}
    for t in txs:
        sum_by_day[t["tx_date"]] = sum_by_day.get(t["tx_date"], 0) + t["amount_cents"]

    balance_diffs: list[dict[str, Any]] = []
    ordered_days = sorted(daily_bal_map.items(), key=lambda x: x[0])
    for i in range(1, len(ordered_days)):
        prev_bal = ordered_days[i - 1][1]
        cur_d, cur_bal = ordered_days[i]
        expected_delta = cur_bal - prev_bal
        actual_delta = sum_by_day.get(cur_d.isoformat(), 0)
        if expected_delta != actual_delta:
            balance_diffs.append({
                "data": cur_d.isoformat(),
                "esperado_brl": round(expected_delta / 100, 2),
                "extraido_brl": round(actual_delta / 100, 2),
                "diferenca_brl": round((actual_delta - expected_delta) / 100, 2),
            })

    dates = [t["tx_date"] for t in txs]
    return {
        "pages": len(pages_text),
        "period_start": min(dates) if dates else None,
        "period_end": max(dates) if dates else None,
        "txs": txs,
        "unmatched_lines": unmatched,
        "balance_diffs": balance_diffs,
    }


def parse_inter_pdf(path: str, source_file: str, pdf_password: str) -> dict[str, Any]:
    with _open_pdf(path, pdf_password) as pdf:
        pages_text = [p.extract_text() or "" for p in pdf.pages]
    return parse_inter_lines(pages_text, source_file)


def match_rule(tx: dict[str, Any], rules: list[dict[str, Any]]) -> dict[str, Any] | None:
    hay = f"{tx['operation_type']} {tx['clean_merchant']} {tx['raw_description'].upper()}"
    for r in rules:
        if not r.get("active", True):
            continue
        pat = norm(r.get("pattern", ""))
        if not pat:
            continue
        mtype = str(r.get("match_type") or "CONTAINS").upper()
        if mtype == "EXACT":
            matched = tx["clean_merchant"] == pat
        elif mtype == "STARTS_WITH":
            matched = tx["clean_merchant"].startswith(pat)
        elif mtype == "REGEX":
            try:
                matched = bool(re.search(r["pattern"], hay, re.I))
            except re.error:
                matched = False
        else:
            matched = pat in hay
        if matched:
            return r
    return None


# ---------- Endpoints ----------
@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "supabase_url_ok": bool(SUPABASE_URL),
        "service_key_configurada": bool(SUPABASE_SERVICE_KEY),
        "pdf_password_configurada": bool(INTER_PDF_PASSWORD),
    }


@app.post("/api/import/pdf")
async def import_pdf(
    file: UploadFile = File(...),
    dry_run: bool = Form(True),
    authorization: str = Header(default=""),
):
    user_id, user_jwt = verify_supabase_jwt(authorization)
    db_token, db_apikey = db_auth_headers(user_jwt)

    filename = Path(file.filename or "extrato.pdf").name
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(400, "Envie um arquivo .pdf.")

    content = await file.read()
    if not content:
        raise HTTPException(400, "Arquivo PDF vazio.")

    file_sha256 = hashlib.sha256(content).hexdigest()

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
            tmp.write(content)
            tmp_path = tmp.name
        parsed = parse_inter_pdf(tmp_path, filename, INTER_PDF_PASSWORD)
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)

    txs = parsed["txs"]
    if not txs:
        return JSONResponse(
            status_code=422,
            content={
                "erro": "Nenhuma transação encontrada no PDF.",
                "paginas": parsed["pages"],
                "linhas_nao_reconhecidas": parsed["unmatched_lines"][:20],
            },
        )

    categories = _sb_request(
        "GET", "/rest/v1/categories", token=db_token, apikey=db_apikey,
        params=[("select", "id,code,display_name")],
    ) or []
    cat_by_id = {c["id"]: c for c in categories}

    rules = _sb_request(
        "GET", "/rest/v1/categorization_rules", token=db_token, apikey=db_apikey,
        params=[
            ("user_id", f"eq.{user_id}"),
            ("active", "eq.true"),
            ("order", "priority.asc"),
        ],
    ) or []

    existing = _sb_request(
        "GET", "/rest/v1/transactions", token=db_token, apikey=db_apikey,
        params=[
            ("user_id", f"eq.{user_id}"),
            ("tx_date", f"gte.{parsed['period_start']}"),
            ("tx_date", f"lte.{parsed['period_end']}"),
            ("select", "id,tx_date,amount_cents,direction,canonical_key,clean_merchant,tx_hash_exato,tx_hash_flexivel"),
        ],
    ) or []

    existing_exact = {e.get("tx_hash_exato") for e in existing if e.get("tx_hash_exato")}
    existing_sig_counts = Counter(
        (
            e["tx_date"],
            e["amount_cents"],
            e["direction"],
            canonical_key(e.get("canonical_key") or e.get("clean_merchant") or ""),
        )
        for e in existing
    )
    existing_flex_counts = Counter(
        e.get("tx_hash_flexivel") for e in existing if e.get("tx_hash_flexivel")
    )

    to_insert: list[dict[str, Any]] = []
    exact_dups: list[dict[str, Any]] = []
    possible_dups: list[dict[str, Any]] = []
    review_preview: list[dict[str, Any]] = []

    for tx in txs:
        sig = (tx["tx_date"], tx["amount_cents"], tx["direction"], tx["canonical_key"])
        if tx["tx_hash_exato"] in existing_exact:
            exact_dups.append({"data": tx["tx_date"], "desc": tx["clean_merchant"], "brl": tx["amount_cents"] / 100})
            if existing_sig_counts[sig] > 0:
                existing_sig_counts[sig] -= 1
            if existing_flex_counts[tx["tx_hash_flexivel"]] > 0:
                existing_flex_counts[tx["tx_hash_flexivel"]] -= 1
            continue

        if existing_flex_counts[tx["tx_hash_flexivel"]] > 0 or existing_sig_counts[sig] > 0:
            possible_dups.append({"data": tx["tx_date"], "desc": tx["clean_merchant"], "brl": tx["amount_cents"] / 100})
            if existing_flex_counts[tx["tx_hash_flexivel"]] > 0:
                existing_flex_counts[tx["tx_hash_flexivel"]] -= 1
            if existing_sig_counts[sig] > 0:
                existing_sig_counts[sig] -= 1
            continue

        rule = match_rule(tx, rules)
        if rule:
            kind = rule["kind"]
            cat_id = rule.get("category_id")
            obs = rule.get("default_obs")
            pm = rule.get("payment_method") or tx["payment_method"]
            needs_review = not bool(rule.get("auto_confirm", True))
        else:
            kind = "INCOME" if tx["direction"] == "IN" else "EXPENSE"
            cat_id = None
            obs = None
            pm = tx["payment_method"]
            needs_review = True

        row = {
            **tx,
            "user_id": user_id,
            "duplicate_status": "UNIQUE",
            "kind": kind,
            "payment_method": pm,
            "category_id": cat_id,
            "obs": obs,
            "needs_review": needs_review,
        }
        to_insert.append(row)
        if needs_review:
            review_preview.append({
                "data": tx["tx_date"],
                "desc": tx["clean_merchant"],
                "tipo_sugerido": kind,
                "brl": tx["amount_cents"] / 100,
                "motivo": "regra pede confirmação" if rule else "sem regra",
            })

    summary = {
        "modo": "DRY_RUN (nada gravado)" if dry_run else "GRAVADO_NO_SUPABASE",
        "arquivo": filename,
        "periodo": f"{parsed['period_start']} a {parsed['period_end']}",
        "paginas": parsed["pages"],
        "total_extraidas": len(txs),
        "novas_para_inserir": len(to_insert),
        "duplicatas_exatas_barradas": len(exact_dups),
        "duplicatas_flexiveis_barradas": len(possible_dups),
        "entradas_novas_brl": round(sum(r["amount_cents"] for r in to_insert if r["kind"] == "INCOME") / 100, 2),
        "consumo_novo_brl": round(abs(sum(r["amount_cents"] for r in to_insert if r["kind"] == "EXPENSE")) / 100, 2),
        "investido_novo_brl": round(abs(sum(r["amount_cents"] for r in to_insert if r["kind"] == "INVESTMENT")) / 100, 2),
        "fatura_nova_brl": round(abs(sum(r["amount_cents"] for r in to_insert if r["kind"] == "CARD_PAYMENT")) / 100, 2),
        "pendentes_revisao": len(review_preview),
        "divergencias_saldo_diario": parsed["balance_diffs"],
        "linhas_com_rs_nao_reconhecidas": parsed["unmatched_lines"][:15],
        "amostra_novas": [
            {
                "data": r["tx_date"],
                "desc": r["clean_merchant"],
                "brl": r["amount_cents"] / 100,
                "kind": r["kind"],
                "categoria": cat_by_id.get(r["category_id"], {}).get("display_name", "PENDENTE"),
                "review": r["needs_review"],
            }
            for r in to_insert[:12]
        ],
        "fila_revisao_preview": review_preview[:20],
    }

    if dry_run or not to_insert:
        return summary

    status = (
        "COMPLETED_WITH_WARNINGS"
        if (parsed["balance_diffs"] or parsed["unmatched_lines"] or possible_dups)
        else "COMPLETED"
    )
    batch_rows = _sb_request(
        "POST", "/rest/v1/import_batches", token=db_token, apikey=db_apikey,
        prefer="return=representation",
        payload={
            "user_id": user_id,
            "source_file": filename,
            "source_type": "INTER_PDF",
            "file_sha256": file_sha256,
            "period_start": parsed["period_start"],
            "period_end": parsed["period_end"],
            "status": status,
            "total_extracted": len(txs),
            "total_inserted": len(to_insert),
            "total_exact_duplicates": len(exact_dups),
            "total_possible_duplicates": len(possible_dups),
        },
    )
    batch_id = batch_rows[0]["id"] if isinstance(batch_rows, list) and batch_rows else None

    _sb_request(
        "POST", "/rest/v1/transactions", token=db_token, apikey=db_apikey,
        prefer="return=minimal",
        payload=to_insert,
    )
    summary["batch_id"] = batch_id
    summary["inseridas"] = len(to_insert)
    return summary
