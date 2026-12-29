"""
Módulo: src/utils/normalizer.py
Função: Padronizar strings, converter valores monetários sem erro de float
        e gerar as três chaves de hash (arquivo, exata e flexível).
Papel na arquitetura: Garantir higiene de dados (MAIÚSCULO, sem acentos) e
        fornecer as funções puras que sustentam a redundância anti-duplicidade.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from datetime import date
from decimal import Decimal
from pathlib import Path


class NormalizadorTexto:
    """Coleção de utilitários determinísticos para higienização e hashing."""

    PREFIXOS_ADQUIRENCIA = re.compile(r"\b(MP|PTY|ZIG|DL|PAG|EC)\b[\s*]*")
    PREFIXO_DOC_NUMERICO = re.compile(r"^\d{6,}")
    NAO_ALFANUM = re.compile(r"[^A-Z0-9]+")

    @staticmethod
    def normalizar(texto: str) -> str:
        """Remove acentos, colapsa espaços extras e converte para MAIÚSCULO."""
        if not texto:
            return ""
        sem_acento = "".join(
            char for char in unicodedata.normalize("NFKD", texto)
            if not unicodedata.combining(char)
        )
        return re.sub(r"\s+", " ", sem_acento).strip().upper()

    @classmethod
    def limpar_estabelecimento(cls, descricao_bruta: str) -> str:
        """Remove prefixos variáveis do Banco Inter ('No estabelecimento', 'Cp :NNNN-')."""
        texto = descricao_bruta.strip()
        texto = re.sub(r"^No\s+estabelecimento\s+", "", texto, flags=re.IGNORECASE)
        texto = re.sub(r"^Cp\s*:\s*\d+\s*-\s*", "", texto, flags=re.IGNORECASE)
        return cls.normalizar(texto)

    @classmethod
    def gerar_chave_canonica(cls, estabelecimento_limpo: str) -> str:
        """
        Gera chave compacta sem adquirentes/pontuação para cruzar fontes distintas.
        Exemplo: 'MP *SANDUICHERIAS' (PDF) e 'MP SANDUICHERIAS' (Excel) -> 'SANDUICHERIAS'.
        """
        texto = cls.normalizar(estabelecimento_limpo)
        texto = cls.PREFIXOS_ADQUIRENCIA.sub(" ", texto)
        texto = cls.PREFIXO_DOC_NUMERICO.sub("", texto)
        return cls.NAO_ALFANUM.sub("", texto)[:24]

    @staticmethod
    def brl_para_centavos(sinal: str, valor_brl: str) -> int:
        """Converte '1.500,00' + sinal '-' em inteiro exato (-150000 centavos)."""
        valor_decimal = Decimal(valor_brl.replace(".", "").replace(",", "."))
        centavos = int((valor_decimal * 100).to_integral_value())
        return -centavos if sinal == "-" else centavos

    @staticmethod
    def hash_arquivo_sha256(caminho: Path) -> str:
        """Camada 1 de redundância: SHA-256 dos bytes brutos do PDF."""
        digest = hashlib.sha256()
        with caminho.open("rb") as arq:
            for bloco in iter(lambda: arq.read(65536), b""):
                digest.update(bloco)
        return digest.hexdigest()

    @staticmethod
    def hash_tx_exato(
        tx_date: date,
        amount_cents: int,
        operation_type: str,
        clean_merchant: str,
        seq_in_day: int,
    ) -> str:
        """
        Camada 2 de redundância: identifica exatamente o lançamento no extrato.
        O seq_in_day evita colidir duas compras idênticas no mesmo dia (ex.: 2 Ubers iguais).
        """
        assinatura = (
            f"{tx_date.isoformat()}|{amount_cents}|{operation_type}"
            f"|{clean_merchant}|{seq_in_day}"
        )
        return hashlib.sha256(assinatura.encode("utf-8")).hexdigest()

    @staticmethod
    def hash_tx_flexivel(
        tx_date: date,
        amount_cents: int,
        direction: str,
        canonical_key: str,
    ) -> str:
        """
        Camada 3 de redundância: ignora operação e prefixos variáveis de maquininha
        para detectar duplicidade entre PDF, CSV/OFX ou histórico do Excel.
        """
        assinatura = f"{tx_date.isoformat()}|{amount_cents}|{direction}|{canonical_key}"
        return hashlib.sha256(assinatura.encode("utf-8")).hexdigest()
