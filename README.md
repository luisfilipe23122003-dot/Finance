## Sobre o Finance Inter

O **Finance Inter** é uma aplicação web progressiva (**PWA**) desenvolvida para simplificar o monitoramento financeiro individual. A proposta é unificar todos os registros de entradas, gastos, faturas e patrimônio do usuário em uma única plataforma, permitindo acompanhar a evolução do dinheiro ao longo do mês de forma prática e inteligente.

### Principais funcionalidades
* **Visão unificada do mês:** acompanhamento centralizado de receitas, despesas, investimentos e patrimônio líquido.
* **Importação automatizada de extratos (PDF):** envio de extratos do Banco Inter com extração automática via FastAPI, pré-visualização (*dry run*) e validação de saldo diário.
* **Prevenção de duplicatas e categorização:** identificação de lançamentos repetidos por hash e aplicação de regras personalizadas de categorização, com fila de **Revisão** para itens pendentes.
* **Multi-usuário com isolamento de dados:** autenticação via Supabase Auth e **Row Level Security (RLS)** ativo em todas as tabelas, garantindo que cada usuário acesse exclusivamente os próprios registros.
* **Pronto para celular (PWA):** interface *mobile-first* que pode ser instalada diretamente na tela inicial do Android e iOS, sem necessidade de loja de aplicativos.

### Stack utilizada
* **Frontend:** HTML, CSS e JavaScript (estático + PWA com `manifest.json` e Service Worker)
* **Backend:** Python + FastAPI + Uvicorn + `pdfplumber` (parser e auditoria de PDF)
* **Banco de Dados & Auth:** Supabase (PostgreSQL com RLS e REST API)

### Estrutura de pastas
```text
Finance/
├── api/
│   └── main.py                         # API FastAPI (upload de PDF, CORS e validação JWT)
├── config/
│   ├── __init__.py
│   └── settings.py                     # Configurações gerais do projeto
├── src/
│   ├── domain/
│   │   └── models.py                   # Modelos de domínio
│   ├── extractors/
│   │   ├── excel_history_extractor.py  # Extrator de histórico via Excel
│   │   └── inter_pdf_extractor.py      # Extrator de extratos PDF do Banco Inter
│   ├── repositories/
│   │   └── supabase_repo.py            # Integração com Supabase
│   ├── services/
│   │   ├── categorizer.py              # Regras de categorização
│   │   ├── deduplicator.py             # Deduplicação por hash
│   │   └── pipeline.py                 # Orquestração da importação
│   └── utils/
│       └── normalizer.py               # Normalização de texto e valores
├── web/
│   ├── icons/                          # Ícones do PWA (Android e iOS)
│   │   ├── apple-touch-icon.png
│   │   ├── icon-192.png
│   │   ├── icon-512-maskable.png
│   │   └── icon-512.png
│   ├── app.js                          # Lógica da interface e registro do Service Worker
│   ├── config.example.js               # Modelo de configuração pública do Supabase
│   ├── index.html                      # Estrutura principal da aplicação
│   ├── manifest.json                   # Manifesto do PWA
│   ├── styles.css                      # Estilização da interface
│   └── sw.js                           # Service Worker (cache do shell estático)
├── .gitignore
├── main.py
└── requirements.txt
```

### Como rodar localmente
1. **Backend:**
   ```bash
   python -m uvicorn api.main:app --reload --host 127.0.0.1 --port 8000
   ```
2. **Frontend:**
   Copie `web/config.example.js` para `web/config.js`, preencha com a URL e a chave pública (`anon`/`publishable`) do seu projeto Supabase e sirva a pasta `web/` localmente:
   ```bash
   python -m http.server 5500 -d web
   ```
