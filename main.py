"""
Módulo: main.py
Função: Ponto de entrada via linha de comando (CLI) para processar PDFs do Banco Inter.
Exemplos de uso no VS Code / PowerShell:
  1) Testar leitura e auditoria agora, sem precisar do Supabase:
     python main.py --pdf "extratos/Extrato-01-11-2026-a-30-11-2026-PDF.pdf" --offline
  2) Simular contra o banco real (checa duplicatas, mas não grava):
     python main.py --pdf "extratos/Extrato-01-11-2026-a-30-11-2026-PDF.pdf" --dry-run
  3) Processar e gravar no Supabase:
     python main.py --pdf "extratos/Extrato-01-11-2026-a-30-11-2026-PDF.pdf"
"""

from __future__ import annotations

import argparse

from config.settings import AppSettings
from src.extractors.inter_pdf_extractor import ExtratorExtratoInter
from src.repositories.supabase_repo import RepositorioSupabase
from src.services.deduplicator import VerificadorRedundancia
from src.services.pipeline import PipelineImportacaoInter


def criar_parser_args() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="ETL Banco Inter PDF -> Supabase")
    parser.add_argument("--pdf", required=True, help="Caminho do extrato PDF do Inter")
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Executa extração, auditoria de saldo e categorização sem conectar ao Supabase",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Consulta duplicatas no Supabase, mas não grava nenhuma linha",
    )
    parser.add_argument(
        "--forcar",
        action="store_true",
        help="Ignora bloqueio do hash do arquivo (Camada 1) e revalida item a item",
    )
    return parser


def main() -> None:
    args = criar_parser_args().parse_args()
    settings = AppSettings.carregar(exigir_supabase=not args.offline)

    extrator = ExtratorExtratoInter(password=settings.inter_pdf_password)
    verificador = VerificadorRedundancia()
    repo = None if args.offline else RepositorioSupabase(settings)

    pipeline = PipelineImportacaoInter(
        extrator=extrator,
        verificador=verificador,
        repo=repo,
    )
    pipeline.executar(
        pdf_path=args.pdf,
        dry_run=args.dry_run,
        forcar_reprocessamento=args.forcar,
    )


if __name__ == "__main__":
    main()
