# Decision log: telco customer churn

The choices that shaped this project, in the order of the data flow, with the reason for each and what it implies. Each entry records a decision that was actually taken; the reasons come from the notebooks, the report specification and the model. Recorded in December 2026.

| ID | Decision | Area | Status |
|---|---|---|---|
| [D01](#d01-keep-the-sources-names-and-values) | Keep the source's column names and values | Lakehouse | Adopted |
| [D02](#d02-quality-gates-that-stop-the-run) | Quality gates that stop the run before writing | Lakehouse | Adopted |
| [D03](#d03-exact-types-for-money-in-the-lakehouse) | Exact types for money in the lakehouse | Lakehouse | Adopted |
| [D04](#d04-hashed-surrogate-keys) | Hashed surrogate keys for the dimensions | Lakehouse | Adopted |
| [D05](#d05-source-location-as-parameters) | Source location as parameters | Model | Adopted |
| [D06](#d06-labels-and-bands-as-calculated-columns-for-now) | Labels and bands as calculated columns, for now | Model | Adopted, revisit |
| [D07](#d07-customer-relationship-left-bidirectional) | Customer relationship left bidirectional | Model | Change proposed, not applied |
| [D08](#d08-at-risk-means-churn-score-65-or-higher) | At risk means Churn Score 65 or higher | Metrics | Adopted |
| [D09](#d09-a-fixed-company-benchmark) | A fixed company benchmark | Metrics | Adopted |
| [D10](#d10-one-standard-and-one-catalog-for-every-measure) | One standard and one catalog for every measure | Governance | Adopted |
| [D11](#d11-an-executive-report-in-three-steps) | An executive report in three steps | Report | Adopted |
| [D12](#d12-what-the-data-cannot-say) | What the data cannot say: tenure instead of time, no Satisfaction Score, reasons as reported | Report | Adopted |
| [D13](#d13-two-reports-on-one-model-for-two-languages) | Two reports on one model for two languages | Localization | Adopted |
| [D14](#d14-public-embed-loaded-on-request) | Public embed, loaded on request | Publishing | Adopted |

## Lakehouse

### D01. Keep the source's names and values

- **Context:** the Hugging Face dataset uses English column names with spaces (`Customer ID`, `Churn Reason`); the notebooks are documented in Portuguese.
- **Decision:** silver and gold keep every original column name and value; only new tables and surrogate keys get new names. Delta column mapping is turned on so names with spaces are allowed.
- **Consequences:** each column traces back to the source one to one. Portuguese is added later, in the semantic model (D13), not in the data.

### D02. Quality gates that stop the run

- **Context:** the pipeline overwrites the silver and gold tables on every run.
- **Decision:** every rule is an `assert` in the notebook: expected row counts, unique IDs, 0/1 flags, the 52 source columns, unique keys without hash collisions, one fact row per customer. If any rule fails, the notebook stops before writing and the pipeline activity fails.
- **Consequences:** a bad load never replaces good tables. Reruns are idempotent: the same input produces the same tables.

### D03. Exact types for money in the lakehouse

- **Decision:** counts and flags are integers, money is `decimal(12,2)`, coordinates are `double`, and Zip Code stays text with its 5 digits.
- **Why:** exact decimals avoid floating-point noise in the totals shown in Power BI.

### D04. Hashed surrogate keys

- **Decision:** each dimension's key is the xxHash64 of its attributes, with nulls written as `~`; the gold notebook checks that no two attribute combinations share a key.
- **Why:** the same row always gets the same key, so reruns keep relationships stable without a key table to maintain.
- **Consequences:** the contract, services and churn dimensions hold one row per distinct combination of their attributes (see the [star schema](star-schema.drawio.svg)).

## Semantic model

### D05. Source location as parameters

- **Decision:** the model reads the gold Delta tables from OneLake through one function, `fnGold`, whose URL is built from the `WorkspaceId` and `LakehouseId` parameters.
- **Why:** anyone can point the model to their own lakehouse by changing two parameters, instead of editing every query.
- **Consequences:** the parameters' default values are the author's IDs. They grant no access on their own; the README explains how to replace them.

### D06. Labels and bands as calculated columns, for now

- **Decision:** `Tenure Band`, `Age Band`, `Offer Label`, `Internet Type Label` and the six Portuguese twin columns are DAX calculated columns, each band sorted by a hidden order column.
- **Why:** they were needed by the report before the gold layer had them.
- **Revisit:** the report specification marks them to move upstream to the gold layer, where they belong.

### D07. Customer relationship left bidirectional

- **Context:** `dim_customer` to `fact_customer` is one to one and filters both ways.
- **Proposed:** change it to single direction, the modeling standard, which avoids ambiguous filter paths as the model grows.
- **Status:** not applied. No visual needs the bidirectional filter; the change stays on the list for the next model revision.

## Metrics and governance

### D08. At risk means Churn Score 65 or higher

- **Decision:** an at-risk customer is an active customer with `Churn Score >= 65`, stored once as the `At-Risk Score Threshold` measure.
- **Why:** 65 is the lowest score among all 1,869 customers who churned.
- **Alternatives considered:** 70 or higher (950 customers) and 80 or higher (96 customers). 65 covers every score at which customers have churned: 1,385 active customers holding $84K of monthly revenue.
- **Consequences:** changing the threshold measure moves every at-risk metric at once.

### D09. A fixed company benchmark

- **Decision:** `Company Churn Rate` ignores every filter and slicer.
- **Why:** each breakdown (contract, tenure, internet type, city) needs the same reference line, 26.5%, to show whether a group churns more or less than the company.

### D10. One standard and one catalog for every measure

- **Decision:** all 18 measures follow one [DAX measure standard](dax-measure-standard.md), built from Microsoft's and SQLBI's published rules: formatted DAX, a three-line description and `KPI_*` taxonomy annotations stored in the model. `tools/kpi_catalog.js` validates them and generates the [KPI catalog](kpi-catalog.md), a JSON export and a Purview glossary import file.
- **Why:** a metric is defined once, in the model, and every document is generated from that definition, so they cannot drift apart.
- **Consequences:** the catalog is ready for the Purview glossary and for the Fabric OneLake catalog, where Microsoft is moving data governance (as of December 2026).

## Report

### D11. An executive report in three steps

- **Decision:** three pages for executives: *Churn at a glance* (how big is the loss), *Why customers leave* (drivers) and *Who to save next* (action). A minimal design where color marks only the loss; a page navigator on every page; slicers only on pages 2 and 3.
- **Why:** in ten seconds, know the size of the loss; in one click, know why; in two clicks, know whom to call.

### D12. What the data cannot say

The dataset shapes what the report may claim:

- **One snapshot, no time series** (a single quarter). Tenure bands replace a timeline as the lifecycle axis, and comparisons are against the company benchmark (D09), not against a previous period.
- **Satisfaction Score is left out.** It leaks the outcome: customers who scored 1 or 2 all churned, and those who scored 4 or 5 never did. Showing it would explain churn with churn.
- **Churn category and reason are shown as reported reasons**, never as predictors: customers gave them after leaving, so they exist only for churned customers.

## Localization and publishing

### D13. Two reports on one model for two languages

- **Context:** the portfolio is bilingual, and Publish to web (D14) does not support multiple-language reports.
- **Decision:** one semantic model serves an English report and a Brazilian Portuguese report.
  - The model has a `pt-BR` culture: names, descriptions and display folders, shown to signed-in users of the Power BI service whose language is Portuguese.
  - Six category columns have `(pt-BR)` twins, sorted like their English versions.
  - The pt-BR report is generated from the English one by `tools/build_ptbr_report.js` and published as a report connected to the same model.
  - Churn, MRR and CLTV stay in English in both reports, as Brazilian data teams use them.
- **Why:** one model means one refresh and one set of numbers; generating the translation keeps both reports identical in content.

### D14. Public embed, loaded on request

- **Decision:** both reports are shared with Publish to web and embedded in the portfolio. The page loads a report only when the visitor asks for it, in the page's language.
- **Why:** it is the only way to show a Power BI report on a static site without asking visitors to sign in. The data is public and describes a fictional company, so a public link exposes nothing sensitive.
- **Consequences:** this works because the model is in Import mode: Publish to web does not support DirectQuery models. Changes reach the embed within about an hour, the embed's cache time.
