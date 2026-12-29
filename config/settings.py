"""
Módulo: config/settings.py
Função: Centralizar o carregamento e a validação de variáveis de ambiente (.env).
Entradas: Arquivo .env ou variáveis de ambiente do sistema operacional.
Saídas: Objeto imutável AppSettings consumido pelo pipeline e repositório.
Regra de segurança: Nenhuma senha, UUID ou chave da API fica escrita no código.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from dotenv import load_dotenv


@dataclass(frozen=True)
class AppSettings:
    """Configurações globais da aplicação carregadas exclusivamente do ambiente."""

    supabase_url: str | None
    supabase_service_key: str | None
    app_owner_user_id: str | None
    inter_pdf_password: str | None

    @classmethod
    def carregar(cls, exigir_supabase: bool = True) -> "AppSettings":
        """Carrega o .env e valida se as credenciais obrigatórias existem."""
        load_dotenv()

        settings = cls(
            supabase_url=os.getenv("SUPABASE_URL"),
            supabase_service_key=os.getenv("SUPABASE_SERVICE_ROLE_KEY"),
            app_owner_user_id=os.getenv("APP_OWNER_USER_ID"),
            inter_pdf_password=os.getenv("INTER_PDF_PASSWORD") or None,
        )

        if exigir_supabase:
            faltando = []
            if not settings.supabase_url:
                faltando.append("SUPABASE_URL")
            if not settings.supabase_service_key:
                faltando.append("SUPABASE_SERVICE_ROLE_KEY")
            if not settings.app_owner_user_id:
                faltando.append("APP_OWNER_USER_ID")
            if faltando:
                raise EnvironmentError(
                    f"Variáveis obrigatórias ausentes no .env: {', '.join(faltando)}"
                )

        return settings
