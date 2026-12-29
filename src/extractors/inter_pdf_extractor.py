"""
Módulo: src/extractors/inter_pdf_extractor.py
Função: Ler o PDF do extrato do Banco Inter (criptografado ou não) via pdfplumber,
        extraindo período, 'Saldo do dia' e lançamentos de forma contínua entre páginas.
Privacidade: Cabeçalho contendo CPF, agência e conta é descartado antes da saída.
Entradas: Caminho do arquivo PDF e senha opcional.
Saídas: Objeto ResultadoExtracao pronto para o VerificadorRedundancia.
"""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

import pdfplumber
from pdfminer.pdfdocument import PDFPasswordIncorrect

from src.domain.models import LoteImportacao, ResultadoExtracao, Transacao
from src.utils.normalizer import NormalizadorTexto


class ExtratorExtratoInter:
    """Parser orientado a estado (preserva a data corrente na quebra de página)."""

    MESES = {
        "JANEIRO": 1, "FEVEREIRO": 2, "MARCO": 3, "ABRIL": 4,
        "MAIO": 5, "JUNHO": 6, "JULHO": 7, "AGOSTO": 8,
        "SETEMBRO": 9, "OUTUBRO": 10, "NOVEMBRO": 11, "DEZEMBRO": 12,
    }

    REGEX_PERIODO = re.compile(
        r"Per[ií]odo:\s*(\d{2}/\d{2}/\d{4})\s+a\s+(\d{2}/\d{2}/\d{4})",
        re.IGNORECASE,
    )
    REGEX_DATA_SALDO = re.compile(
        r"^(\d{1,2})\s+de\s+([A-Za-zÀ-ÿ]+)\s+de\s+(\d{4})\s+Saldo\s+do\s+dia:\s*"
        r"(?P<sign>[-+]?)\s*R\$\s*(?P<val>[\d.]+,\d{2})",
        re.IGNORECASE,
    )
    REGEX_TRANSACAO = re.compile(
        r'^(?P<op>[^:]+):\s+"?(?P<desc>.+?)"?\s+(?P<sign>[-+]?)\s*R\$\s*(?P<val>[\d.]+,\d{2})$'
    )
    PREFIXOS_RODAPE = ("Fale com a gente", "SAC:", "Ouvidoria:", "Deficiência")

    def __init__(self, password: str | None = None) -> None:
        self.password = password

    def extrair(self, pdf_path: str | Path) -> ResultadoExtracao:
        """Executa o parsing completo do extrato e devolve o pacote estruturado."""
        caminho = Path(pdf_path)
        if not caminho.exists():
            raise FileNotFoundError(f"Arquivo PDF não encontrado: {caminho}")

        file_sha = NormalizadorTexto.hash_arquivo_sha256(caminho)
        period_start: date | None = None
        period_end: date | None = None
        saldos_diarios: dict[date, int] = {}
        transacoes: list[Transacao] = []
        nao_reconhecidas: list[tuple[int, str]] = []

        # Estado mantido entre páginas (corrige o corte de data do dia 10/11 no Inter)
        em_secao_transacoes = False
        data_atual: date | None = None
        contador_ocorrencia: dict[str, int] = defaultdict(int)

        try:
            with pdfplumber.open(caminho, password=self.password) as pdf:
                for num_pagina, pagina in enumerate(pdf.pages, start=1):
                    texto = pagina.extract_text() or ""
                    for linha_bruta in texto.splitlines():
                        linha = linha_bruta.strip().replace("\xa0", " ")
                        if not linha or linha.startswith(self.PREFIXOS_RODAPE):
                            continue

                        # Captura o período do extrato sem armazenar CPF/Agência/Conta
                        if period_start is None:
                            m_periodo = self.REGEX_PERIODO.search(linha)
                            if m_periodo:
                                period_start = datetime.strptime(m_periodo.group(1), "%d/%m/%Y").date()
                                period_end = datetime.strptime(m_periodo.group(2), "%d/%m/%Y").date()
                                continue

                        # Detecta cabeçalho de data + saldo diário
                        m_data = self.REGEX_DATA_SALDO.match(linha)
                        if m_data:
                            em_secao_transacoes = True
                            dia, mes_str, ano, sinal, val_str = m_data.groups()
                            mes = self.MESES[NormalizadorTexto.normalizar(mes_str)]
                            data_atual = date(int(ano), mes, int(dia))
                            saldos_diarios[data_atual] = NormalizadorTexto.brl_para_centavos(sinal, val_str)
                            continue

                        # Ignora todo o cabeçalho inicial antes da primeira data
                        if not em_secao_transacoes:
                            continue

                        m_tx = self.REGEX_TRANSACAO.match(linha)
                        if m_tx and data_atual is not None:
                            op = NormalizadorTexto.normalizar(m_tx.group("op"))
                            raw_desc = m_tx.group("desc").strip()
                            clean = NormalizadorTexto.limpar_estabelecimento(raw_desc)
                            canonical = NormalizadorTexto.gerar_chave_canonica(clean)
                            cents = NormalizadorTexto.brl_para_centavos(
                                m_tx.group("sign"), m_tx.group("val")
                            )
                            direction = "OUT" if cents < 0 else "IN"

                            chave_seq = f"{data_atual.isoformat()}|{cents}|{op}|{clean}"
                            contador_ocorrencia[chave_seq] += 1
                            seq = contador_ocorrencia[chave_seq]

                            tx = Transacao(
                                tx_date=data_atual,
                                amount_cents=cents,
                                operation_type=op,
                                raw_description=raw_desc,
                                clean_merchant=clean,
                                canonical_key=canonical,
                                source_file=caminho.name,
                                source_page=num_pagina,
                                seq_in_day=seq,
                                tx_hash_exato=NormalizadorTexto.hash_tx_exato(
                                    data_atual, cents, op, clean, seq
                                ),
                                tx_hash_flexivel=NormalizadorTexto.hash_tx_flexivel(
                                    data_atual, cents, direction, canonical
                                ),
                                daily_balance_ref_cents=saldos_diarios.get(data_atual),
                            )
                            transacoes.append(tx)
                        else:
                            # Qualquer linha inesperada dentro do corpo vira alerta explícito
                            nao_reconhecidas.append((num_pagina, linha))

        except PDFPasswordIncorrect as exc:
            raise ValueError(
                "PDF criptografado: verifique INTER_PDF_PASSWORD no arquivo .env."
            ) from exc

        lote = LoteImportacao(
            source_file=caminho.name,
            file_sha256=file_sha,
            period_start=period_start,
            period_end=period_end,
            total_extracted=len(transacoes),
        )
        return ResultadoExtracao(
            lote=lote,
            transacoes=transacoes,
            saldos_diarios_cents=saldos_diarios,
            linhas_nao_reconhecidas=nao_reconhecidas,
        )
