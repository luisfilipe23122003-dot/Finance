"""
Módulo: src/domain/models.py
Função: Definir os modelos de domínio (Enums e Dataclasses) compartilhados
        entre extrator, verificador de redundância, categorizador e repositório.
Papel na arquitetura: Garantir tipagem forte e contrato único de dados,
        mantendo todos os módulos desacoplados da biblioteca de PDF ou do Supabase.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from enum import Enum


class StatusDuplicidade(str, Enum):
    """Classificação atribuída pelo VerificadorRedundancia a cada lançamento."""

    UNICO = "UNIQUE"
    DUPLICATA_EXATA = "EXACT_DUPLICATE"
    POSSIVEL_DUPLICATA = "POSSIBLE_DUPLICATE"


class TipoLancamento(str, Enum):
    """Natureza contábil do lançamento (evita dupla contagem de fatura/aporte)."""

    DESPESA = "EXPENSE"
    RECEITA = "INCOME"
    INVESTIMENTO = "INVESTMENT"
    PAGAMENTO_FATURA = "CARD_PAYMENT"
    TRANSFERENCIA = "TRANSFER"


@dataclass
class RegraCategorizacao:
    """Representa uma regra vinda da tabela categorization_rules (ou fallback local)."""

    pattern: str
    kind: TipoLancamento
    category_code: str | None
    category_id: str | None = None
    payment_method: str | None = None
    default_obs: str | None = None
    match_type: str = "CONTAINS"
    priority: int = 100
    auto_confirm: bool = True


@dataclass
class Transacao:
    """Representa um lançamento bancário com metadados redundantes para auditoria."""

    tx_date: date
    amount_cents: int
    operation_type: str
    raw_description: str
    clean_merchant: str
    canonical_key: str
    source_file: str
    source_page: int
    seq_in_day: int
    tx_hash_exato: str
    tx_hash_flexivel: str
    daily_balance_ref_cents: int | None = None

    # Preenchidos pelo VerificadorRedundancia
    duplicate_status: StatusDuplicidade = StatusDuplicidade.UNICO
    duplicate_of_tx_id: str | None = None

    # Preenchidos pelo CategorizadorTransacoes
    kind: TipoLancamento = TipoLancamento.DESPESA
    payment_method: str = "DEBITO"
    category_code: str | None = None
    category_id: str | None = None
    obs: str | None = None
    needs_review: bool = True

    @property
    def direction(self) -> str:
        """Retorna 'OUT' para saída (negativo) ou 'IN' para entrada (positivo)."""
        return "OUT" if self.amount_cents < 0 else "IN"

    @property
    def week_start(self) -> date:
        """Retorna a segunda-feira da semana ISO da transação."""
        return self.tx_date - timedelta(days=self.tx_date.weekday())

    def para_dict_supabase(self, user_id: str, import_batch_id: str) -> dict:
        """Serializa o objeto no exato formato esperado pela tabela public.transactions."""
        return {
            "user_id": user_id,
            "import_batch_id": import_batch_id,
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
            "daily_balance_ref_cents": self.daily_balance_ref_cents,
            "tx_hash_exato": self.tx_hash_exato,
            "tx_hash_flexivel": self.tx_hash_flexivel,
            "duplicate_status": self.duplicate_status.value,
            "duplicate_of_tx_id": self.duplicate_of_tx_id,
            "kind": self.kind.value,
            "payment_method": self.payment_method,
            "category_id": self.category_id,
            "obs": self.obs,
            "needs_review": self.needs_review,
        }


@dataclass
class ResultadoAuditoriaSaldo:
    """Resultado da conciliação matemática entre 'Saldo do dia' e soma das transações."""

    tx_date: date
    saldo_esperado_cents: int
    saldo_pdf_cents: int
    movimento_dia_cents: int
    ok: bool


@dataclass
class LoteImportacao:
    """Metadados de auditoria de cada arquivo processado (tabela import_batches)."""

    source_file: str
    file_sha256: str
    period_start: date | None
    period_end: date | None
    source_type: str = "INTER_PDF"
    total_extracted: int = 0
    total_inserted: int = 0
    total_exact_duplicates: int = 0
    total_possible_duplicates: int = 0
    total_balance_alerts: int = 0
    status: str = "PROCESSING"
    notes: dict = field(default_factory=dict)


@dataclass
class ResultadoExtracao:
    """Pacote entregue pelo ExtratorExtratoInter para as etapas seguintes."""

    lote: LoteImportacao
    transacoes: list[Transacao]
    saldos_diarios_cents: dict[date, int]
    linhas_nao_reconhecidas: list[tuple[int, str]]
