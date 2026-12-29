"""
Módulo: src/repositories/supabase_repo.py
Função: Isolar 100% da comunicação com o Supabase (padrão Repository).
        Implementa Camada 1 (file_sha256), Camada 4 (upsert atômico com ignore_duplicates)
        e Camada 5 (registro de auditoria e checagem de sobreposição de período).
Nota sobre RLS: Como o ETL local usa service_role_key (que contorna RLS), todo
        insert/upsert informa explicitamente user_id = settings.app_owner_user_id.
"""

from __future__ import annotations

from datetime import date

from supabase import Client, create_client

from config.settings import AppSettings
from src.domain.models import (
    LoteImportacao,
    RegraCategorizacao,
    TipoLancamento,
    Transacao,
)


class RepositorioSupabase:
    """Camada de persistência PostgreSQL/Supabase."""

    def __init__(self, settings: AppSettings) -> None:
        self.user_id = settings.app_owner_user_id
        self.client: Client = create_client(
            settings.supabase_url,
            settings.supabase_service_key,
        )

    def buscar_lote_por_sha256(self, file_sha256: str) -> dict | None:
        """Camada 1: verifica se exatamente os mesmos bytes de PDF já foram processados."""
        resp = (
            self.client.table("import_batches")
            .select("id, source_file, status, created_at")
            .eq("user_id", self.user_id)
            .eq("file_sha256", file_sha256)
            .neq("status", "FAILED")
            .limit(1)
            .execute()
        )
        return resp.data[0] if resp.data else None

    def buscar_lotes_sobrepostos(self, inicio: date, fim: date) -> list[dict]:
        """Camada 5: detecta se outro extrato já cobriu parte ou todo este período."""
        resp = (
            self.client.table("import_batches")
            .select("id, source_file, period_start, period_end, status")
            .eq("user_id", self.user_id)
            .lte("period_start", fim.isoformat())
            .gte("period_end", inicio.isoformat())
            .neq("status", "FAILED")
            .execute()
        )
        return resp.data or []

    def buscar_hashes_no_periodo(
        self, data_min: date, data_max: date
    ) -> tuple[set[str], dict[str, str]]:
        """
        Consulta com paginação todos os hashes já salvos na janela de datas do PDF.
        Retorna: (set_tx_hash_exato, dict_tx_hash_flexivel_para_tx_id)
        """
        exatos: set[str] = set()
        flexiveis: dict[str, str] = {}
        offset = 0
        passo = 1000

        while True:
            resp = (
                self.client.table("transactions")
                .select("id, tx_hash_exato, tx_hash_flexivel")
                .eq("user_id", self.user_id)
                .gte("tx_date", data_min.isoformat())
                .lte("tx_date", data_max.isoformat())
                .range(offset, offset + passo - 1)
                .execute()
            )
            linhas = resp.data or []
            for row in linhas:
                exatos.add(row["tx_hash_exato"])
                # Mantém o ID do primeiro lançamento original para rastreabilidade
                flexiveis.setdefault(row["tx_hash_flexivel"], row["id"])

            if len(linhas) < passo:
                break
            offset += passo

        return exatos, flexiveis

    def carregar_regras(self) -> list[RegraCategorizacao]:
        """Carrega regras ativas e resolve o code amigável da tabela categories."""
        cats_resp = (
            self.client.table("categories")
            .select("id, code")
            .eq("user_id", self.user_id)
            .execute()
        )
        mapa_cat = {c["id"]: c["code"] for c in (cats_resp.data or [])}

        regras_resp = (
            self.client.table("categorization_rules")
            .select("*")
            .eq("user_id", self.user_id)
            .eq("active", True)
            .order("priority")
            .execute()
        )
        regras: list[RegraCategorizacao] = []
        for r in regras_resp.data or []:
            cat_id = r.get("category_id")
            regras.append(
                RegraCategorizacao(
                    pattern=r["pattern"],
                    match_type=r.get("match_type", "CONTAINS"),
                    priority=r.get("priority", 100),
                    kind=TipoLancamento(r["kind"]),
                    category_id=cat_id,
                    category_code=mapa_cat.get(cat_id),
                    payment_method=r.get("payment_method"),
                    default_obs=r.get("default_obs"),
                    auto_confirm=bool(r.get("auto_confirm", True)),
                )
            )
        return regras

    def criar_lote(self, lote: LoteImportacao) -> str:
        """Registra o início do processamento na tabela import_batches."""
        payload = {
            "user_id": self.user_id,
            "source_file": lote.source_file,
            "source_type": lote.source_type,
            "file_sha256": lote.file_sha256,
            "period_start": lote.period_start.isoformat() if lote.period_start else None,
            "period_end": lote.period_end.isoformat() if lote.period_end else None,
            "total_extracted": lote.total_extracted,
            "status": lote.status,
            "notes": lote.notes,
        }
        resp = self.client.table("import_batches").insert(payload).execute()
        return resp.data[0]["id"]

    def finalizar_lote(self, batch_id: str, lote: LoteImportacao) -> None:
        """Atualiza métricas finais e status de auditoria do lote."""
        payload = {
            "total_inserted": lote.total_inserted,
            "total_exact_duplicates": lote.total_exact_duplicates,
            "total_possible_duplicates": lote.total_possible_duplicates,
            "total_balance_alerts": lote.total_balance_alerts,
            "status": lote.status,
            "notes": lote.notes,
        }
        self.client.table("import_batches").update(payload).eq("id", batch_id).execute()

    def inserir_transacoes_seguras(
        self, batch_id: str, transacoes: list[Transacao]
    ) -> tuple[int, int]:
        """
        Camada 4: realiza upsert com ON CONFLICT (user_id, tx_hash_exato) DO NOTHING.
        Retorna: (inseridos_de_fato, bloqueados_pela_constraint_unique).
        """
        if not transacoes:
            return 0, 0

        inseridos = 0
        tamanho_bloco = 200
        for i in range(0, len(transacoes), tamanho_bloco):
            bloco = transacoes[i : i + tamanho_bloco]
            payload = [tx.para_dict_supabase(self.user_id, batch_id) for tx in bloco]
            resp = (
                self.client.table("transactions")
                .upsert(
                    payload,
                    on_conflict="user_id,tx_hash_exato",
                    ignore_duplicates=True,
                )
                .execute()
            )
            inseridos += len(resp.data or [])

        bloqueados = len(transacoes) - inseridos
        return inseridos, bloqueados
