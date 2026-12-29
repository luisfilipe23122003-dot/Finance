"""
Módulo: src/extractors/excel_history_extractor.py
Extrator OOP para migração do histórico de CONTROLE_GASTOS.xlsx
sem dependência de pandas (usa apenas openpyxl).
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

import openpyxl

PREFIXOS_ADQUIRENCIA = re.compile(r"\b(MP|PTY|ZIG|DL|PAG|EC)\b[\s*]*")
PREFIXO_DOC = re.compile(r"^\d{6,}")
NAO_ALFANUM = re.compile(r"[^A-Z0-9]+")

MAPA_CATEGORIAS = {
    "FIXO": "FIXO",
    "ALIMENTACAO": "ALIMENTACAO",
    "MERCADO": "MERCADO",
    "TRASPORTE": "TRANSPORTE",
    "TRANSPORTE": "TRANSPORTE",
    "LAZER": "LAZER",
    "SAUDE": "SAUDE",
    "OUTROS": "OUTROS",
    "INVESTIMENTO": "INVESTIMENTO",
    "SALARIO": "SALARIO",
    "EXTORNO": "ESTORNO",
    "ESTORNO": "ESTORNO",
    "EXTRA": "EXTRA",
    "RETIRADA": "RETIRADA",
}

MEIOS_VALIDOS = {"DEBITO", "CREDITO", "PIX", "BOLETO"}


def normalizar_texto(texto: Any) -> str:
    if texto is None:
        return ""
    sem_acento = "".join(
        c for c in unicodedata.normalize("NFKD", str(texto))
        if not unicodedata.combining(c)
    )
    return re.sub(r"\s+", " ", sem_acento).strip().upper()


def gerar_chave_canonica(estab_limpo: str) -> str:
    t = normalizar_texto(estab_limpo)
    t = PREFIXOS_ADQUIRENCIA.sub(" ", t)
    t = PREFIXO_DOC.sub("", t)
    return NAO_ALFANUM.sub("", t)[:24]


def sha256_texto(texto: str) -> str:
    return hashlib.sha256(texto.encode("utf-8")).hexdigest()


def sha256_arquivo(caminho: Path) -> str:
    h = hashlib.sha256()
    with caminho.open("rb") as f:
        for bloco in iter(lambda: f.read(65536), b""):
            h.update(bloco)
    return h.hexdigest()


def _parse_data(valor: Any) -> date | None:
    if isinstance(valor, datetime):
        return valor.date()
    if isinstance(valor, date):
        return valor
    if isinstance(valor, str):
        txt = valor.strip()
        for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
            try:
                return datetime.strptime(txt, fmt).date()
            except ValueError:
                continue
    return None


def _valor_para_centavos(valor: Any, *, negativo: bool) -> int:
    if isinstance(valor, str):
        limpo = (
            valor.replace("R$", "")
            .replace(" ", "")
            .replace(".", "")
            .replace(",", ".")
        )
        dec = Decimal(limpo)
    else:
        dec = Decimal(str(valor))
    dec = dec.quantize(Decimal("0.01"))
    cents = int((abs(dec) * 100).to_integral_value())
    return -cents if negativo else cents


@dataclass
class LancamentoExcel:
    tx_date: date
    week_start: date
    amount_cents: int
    direction: str
    operation_type: str
    raw_description: str
    clean_merchant: str
    canonical_key: str
    source_file: str
    source_page: int
    seq_in_day: int
    tx_hash_exato: str
    tx_hash_flexivel: str
    kind: str
    payment_method: str
    category_code: str | None
    obs: str | None
    needs_review: bool
    duplicate_status: str = "UNIQUE"
    duplicate_of_tx_id: str | None = None
    category_id: str | None = None

    def chave_flexivel_tupla(self) -> tuple[str, int, str, str]:
        return (self.tx_date.isoformat(), self.amount_cents, self.direction, self.canonical_key)

    def para_dict_supabase(self, user_id: str, batch_id: str) -> dict[str, Any]:
        return {
            "user_id": user_id,
            "import_batch_id": batch_id,
            "tx_date": self.tx_date.isoformat(),
            "week_start": self.week_start.isoformat(),
            "amount_cents": self.amount_cents,
            "direction": self.direction,
            "operation_type": self.operation_type,
            "raw_description": self.raw_description,
            "clean_merchant": self.clean_merchant,
            "canonical_key": self.canonical_key,
            "source_file": self.source_file,
            "source_page": self.source_page,
            "seq_in_day": self.seq_in_day,
            "daily_balance_ref_cents": None,
            "tx_hash_exato": self.tx_hash_exato,
            "tx_hash_flexivel": self.tx_hash_flexivel,
            "duplicate_status": self.duplicate_status,
            "duplicate_of_tx_id": self.duplicate_of_tx_id,
            "kind": self.kind,
            "payment_method": self.payment_method,
            "category_id": self.category_id,
            "obs": self.obs,
            "needs_review": self.needs_review,
        }


@dataclass
class ResultadoExtracaoExcel:
    file_sha256: str
    source_file: str
    period_start: date
    period_end: date
    lancamentos: list[LancamentoExcel] = field(default_factory=list)
    linhas_ignoradas: list[dict[str, Any]] = field(default_factory=list)
    total_gastos: int = 0
    total_entradas: int = 0
    total_obs: int = 0


class ExtratorExcelHistorico:
    ABA_GASTOS = "REGISTRO - GASTOS"
    ABA_ENTRADAS = "REGISTRO - ENTRADAS"

    def extrair(self, caminho: str | Path) -> ResultadoExtracaoExcel:
        arq = Path(caminho)
        if not arq.exists():
            raise FileNotFoundError(f"Planilha não encontrada: {arq}")

        file_hash = sha256_arquivo(arq)
        wb = openpyxl.load_workbook(arq, data_only=True, read_only=True)
        lancamentos: list[LancamentoExcel] = []
        ignoradas: list[dict[str, Any]] = []
        seq_counter: dict[str, int] = defaultdict(int)
        total_gastos = 0
        total_entradas = 0
        total_obs = 0

        try:
            # --- 1) REGISTRO - GASTOS (colunas A-F; ignora coluna G) ---
            ws_gastos = wb[self.ABA_GASTOS]
            for row_idx, row in enumerate(
                ws_gastos.iter_rows(min_row=2, max_col=6, values_only=True),
                start=2,
            ):
                dt_raw, desc_raw, cat_raw, obs_raw, val_raw, meio_raw = row
                if dt_raw is None and desc_raw is None and val_raw is None:
                    continue

                tx_date = _parse_data(dt_raw)
                if tx_date is None or val_raw is None:
                    ignoradas.append({
                        "aba": self.ABA_GASTOS,
                        "linha": row_idx,
                        "motivo": "data ou valor inválido/vazio",
                    })
                    continue

                cents = _valor_para_centavos(val_raw, negativo=True)
                if cents == 0:
                    ignoradas.append({
                        "aba": self.ABA_GASTOS,
                        "linha": row_idx,
                        "motivo": "valor R$ 0,00",
                        "data": tx_date.isoformat(),
                        "descricao": str(desc_raw).strip() if desc_raw else "",
                    })
                    continue

                raw_desc = str(desc_raw).strip() if desc_raw not in (None, "") else "SEM DESCRICAO"
                clean = normalizar_texto(raw_desc)
                canon = gerar_chave_canonica(clean)
                cat_code = MAPA_CATEGORIAS.get(normalizar_texto(cat_raw))
                meio_norm = normalizar_texto(meio_raw) if meio_raw else "DEBITO"
                payment_method = meio_norm if meio_norm in MEIOS_VALIDOS else "DEBITO"
                op_type = f"HISTORICO EXCEL {payment_method}"

                chave_seq = f"{tx_date.isoformat()}|{cents}|{op_type}|{clean}"
                seq_counter[chave_seq] += 1
                seq = seq_counter[chave_seq]

                tx_hash_exato = sha256_texto(f"{chave_seq}|{seq}")
                tx_hash_flex = sha256_texto(f"{tx_date.isoformat()}|{cents}|OUT|{canon}")
                kind = "INVESTMENT" if cat_code == "INVESTIMENTO" else "EXPENSE"
                obs = str(obs_raw).strip() if obs_raw not in (None, "") else None
                if obs:
                    total_obs += 1

                lancamentos.append(
                    LancamentoExcel(
                        tx_date=tx_date,
                        week_start=tx_date - timedelta(days=tx_date.weekday()),
                        amount_cents=cents,
                        direction="OUT",
                        operation_type=op_type,
                        raw_description=raw_desc,
                        clean_merchant=clean,
                        canonical_key=canon,
                        source_file=arq.name,
                        source_page=row_idx,
                        seq_in_day=seq,
                        tx_hash_exato=tx_hash_exato,
                        tx_hash_flexivel=tx_hash_flex,
                        kind=kind,
                        payment_method=payment_method,
                        category_code=cat_code,
                        obs=obs,
                        needs_review=(cat_code is None),
                    )
                )
                total_gastos += 1

            # --- 2) REGISTRO - ENTRADAS (colunas A-D) ---
            ws_entradas = wb[self.ABA_ENTRADAS]
            for row_idx, row in enumerate(
                ws_entradas.iter_rows(min_row=2, max_col=4, values_only=True),
                start=2,
            ):
                dt_raw, desc_raw, cat_raw, val_raw = row
                if dt_raw is None and desc_raw is None and val_raw is None:
                    continue

                tx_date = _parse_data(dt_raw)
                if tx_date is None or val_raw is None:
                    ignoradas.append({
                        "aba": self.ABA_ENTRADAS,
                        "linha": row_idx,
                        "motivo": "data ou valor inválido/vazio",
                    })
                    continue

                cents = _valor_para_centavos(val_raw, negativo=False)
                if cents == 0:
                    ignoradas.append({
                        "aba": self.ABA_ENTRADAS,
                        "linha": row_idx,
                        "motivo": "valor R$ 0,00",
                        "data": tx_date.isoformat(),
                    })
                    continue

                raw_desc = str(desc_raw).strip() if desc_raw not in (None, "") else "SEM DESCRICAO"
                clean = normalizar_texto(raw_desc)
                canon = gerar_chave_canonica(clean)
                cat_code = MAPA_CATEGORIAS.get(normalizar_texto(cat_raw))
                op_type = "HISTORICO EXCEL ENTRADA"

                chave_seq = f"{tx_date.isoformat()}|{cents}|{op_type}|{clean}"
                seq_counter[chave_seq] += 1
                seq = seq_counter[chave_seq]

                tx_hash_exato = sha256_texto(f"{chave_seq}|{seq}")
                tx_hash_flex = sha256_texto(f"{tx_date.isoformat()}|{cents}|IN|{canon}")

                lancamentos.append(
                    LancamentoExcel(
                        tx_date=tx_date,
                        week_start=tx_date - timedelta(days=tx_date.weekday()),
                        amount_cents=cents,
                        direction="IN",
                        operation_type=op_type,
                        raw_description=raw_desc,
                        clean_merchant=clean,
                        canonical_key=canon,
                        source_file=arq.name,
                        source_page=row_idx,
                        seq_in_day=seq,
                        tx_hash_exato=tx_hash_exato,
                        tx_hash_flexivel=tx_hash_flex,
                        kind="INCOME",
                        payment_method="PIX",
                        category_code=cat_code,
                        obs=None,
                        needs_review=(cat_code is None),
                    )
                )
                total_entradas += 1
        finally:
            wb.close()

        if not lancamentos:
            raise ValueError("Nenhum lançamento válido encontrado na planilha.")

        datas = [t.tx_date for t in lancamentos]
        return ResultadoExtracaoExcel(
            file_sha256=file_hash,
            source_file=arq.name,
            period_start=min(datas),
            period_end=max(datas),
            lancamentos=lancamentos,
            linhas_ignoradas=ignoradas,
            total_gastos=total_gastos,
            total_entradas=total_entradas,
            total_obs=total_obs,
        )
