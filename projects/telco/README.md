# Telco customer churn: Microsoft Fabric + Power BI

An end-to-end analytics project on a churn dataset for a fictional telecom company (7,043 customers in California, Q3 snapshot). A Fabric pipeline ingests the raw data into a medallion lakehouse, and a Power BI report explains who left, why, and which customers to save next.

![Architecture](docs/architecture.drawio.svg)

*The diagram is a `.drawio.svg`: it shows as an image here and opens as an editable diagram in [draw.io](https://www.drawio.com/).*

## How it works

| Step | Item | What it does |
|---|---|---|
| Ingest | `pl_ingestion_telco` (data pipeline) | Lists the dataset's Parquet files through the Hugging Face API and copies the train, validation and test splits into the lakehouse, then runs the two notebooks. |
| Bronze | `Files/bronze/telco` | Raw Parquet files, one folder per split. |
| Silver | `nb_silver_telco` → `silver_clientes` | Combines the 3 splits into one Delta table, fixes data types and stops the run if any validation fails (row counts, unique IDs, valid flags). |
| Gold | `nb_gold_telco` → star schema | Builds 5 dimensions (customer, location, contract, services, churn) and `fact_customer`, with hashed keys and integrity checks. |
| Model | `churn_report.SemanticModel` | Imports the gold tables from OneLake and adds 18 DAX measures (churn rate, revenue lost, at-risk revenue) plus tenure and age bands. |
| Report | `churn_report.Report` | Three pages: **Churn at a glance**, **Why customers leave** and **Who to save next**. |

Column names and values keep the source's original language (English). The notebooks are documented in Portuguese.

## Key findings

- **1 in 4 customers churned** (26.5%), taking **$139K of monthly revenue** with them.
- **Month-to-month fiber customers churn at 59%**, 2.2× the company rate; the first 6 months carry the highest risk.
- **1,385 active customers are at risk** (churn score ≥ 65), holding **$84K of monthly revenue** that can still be saved.

## What it demonstrates

- **Data quality gates:** each notebook checks row counts, unique IDs, flag values and referential integrity, and stops the pipeline before writing if a rule fails. Reruns are idempotent.
- **Dimensional modeling:** a star schema with deterministic hashed keys and hidden technical columns.
- **Metric governance:** every DAX measure has one definition, a business description and a taxonomy, checked by a script and published as a [KPI catalog](docs/kpi-catalog.md).
- **Version control:** the report and model are stored as text (PBIP: PBIR and TMDL), so every change shows up as a readable diff in Git.
- **Storytelling:** each report page answers one executive question, with a headline that states the finding.

## Repository layout

```
telco/
├── pipeline/            Fabric data pipeline export (JSON)
├── notebook/            PySpark notebooks: bronze → silver → gold
├── churn_report.pbip    Power BI project; open this in Power BI Desktop
├── churn_report.SemanticModel/   model definition (TMDL)
├── churn_report.Report/          report definition (PBIR) and theme
├── tools/kpi_catalog.js validates the measures and rebuilds the KPI catalog
└── docs/                architecture diagram, DAX standard, KPI catalog
```

## Metrics

Every measure follows one [DAX measure standard](docs/dax-measure-standard.md), combining Microsoft's and SQLBI's rules: formatted DAX, a three-line description and `KPI_*` taxonomy annotations stored in the model. `node tools/kpi_catalog.js` turns them into the [KPI catalog](docs/kpi-catalog.md) (dictionary and lineage), a JSON export and a Purview glossary import file.

## Run it yourself

1. In a Fabric workspace, create a lakehouse named `lh_telco` and import the two notebooks, attaching `lh_telco` as their default lakehouse.
2. Zip the `pipeline/pl_ingestion_telco` folder, import it as a pipeline template, and bind its three connections: the Hugging Face API, Hugging Face file downloads (HTTP) and `lh_telco`.
3. Run the pipeline. The gold tables appear in the lakehouse.
4. Open `churn_report.pbip` in Power BI Desktop, set the `WorkspaceId` and `LakehouseId` parameters (Transform data → Edit parameters) to your workspace and `lh_telco` IDs, and refresh. Both IDs appear in the lakehouse URL: `app.fabric.microsoft.com/groups/<WorkspaceId>/lakehouses/<LakehouseId>`.

## Built with

Microsoft Fabric (Data Factory pipeline, Lakehouse, PySpark notebooks, Delta Lake) · Power BI (PBIP project with PBIR and TMDL, DAX, Azure Maps) · Data: [aai510-group1/telco-customer-churn](https://huggingface.co/datasets/aai510-group1/telco-customer-churn) on Hugging Face, which describes customers of a fictional telecom company
