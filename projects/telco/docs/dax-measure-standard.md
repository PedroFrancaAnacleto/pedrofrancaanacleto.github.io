# DAX measure standard

How every measure in `churn_report.SemanticModel` is written, described and classified, so that people, AI tools and data catalogs read the same definition. The catalog built from it is [kpi-catalog.md](kpi-catalog.md).

**Sources**
- Microsoft, [`semantic-model-authoring` skill](https://github.com/microsoft/skills-for-fabric/tree/main/plugins/fabric-skills/skills/semantic-model-authoring) in `skills-for-fabric`: `kb/dax.md`, `kb/modeling-standards.md`, `optimize-for-ai.md`.
- Microsoft, [Best Practice Analyzer rules](https://github.com/microsoft/Analysis-Services/tree/master/BestPracticeRules) (`BPARules.json`).
- SQLBI, [DAX Format](https://docs.sqlbi.com/dax-style/dax-format) and [DAX Naming Conventions](https://docs.sqlbi.com/dax-style/dax-naming-conventions) (source: `sql-bi/docs`).
- Microsoft, [Purview glossary terms](https://learn.microsoft.com/purview/unified-catalog-glossary-terms-create-manage).

## 1. DAX code

- Columns as `'table'[Column]`, always with quotes; measures as `[Measure]`, never with a table name.
- Build on base measures: one definition per business rule (`[Customers]`, `[MRR]`, `[Customer Lifetime Value]`, `[At-Risk Score Threshold]`). Never repeat `SUM ( ... )` with a filter.
- `CALCULATE` with column predicates wrapped in `KEEPFILTERS`; never a table as a filter argument, never the shortened `[Measure] ( filter )` syntax.
- `DIVIDE` for every ratio; keep BLANK as BLANK (no `+ 0`, no `COALESCE ( ..., 0 )`); no `IFERROR`.
- Intent-revealing functions: `REMOVEFILTERS` to clear filters, `SELECTEDVALUE`, `TREATAS`.
- Variables named `_PascalCase`; a measure with variables ends with `_Result` and `RETURN _Result`.
- Layout (DAX Formatter "long" format): a space before every parenthesis and around operators; a call with simple arguments may stay on one line (`DIVIDE ( [MRR Lost], [MRR] )`); otherwise one argument per line, indented 4 spaces, closing parenthesis aligned with the call.
- Comments only for business rules the code can't show (`// Churn = 1 only when Customer Status = Churned`). The descriptor lives in the metadata, not in the code.
- Format string on every numeric measure: `#,0` counts, `#,0.0%` percentages, `\$#,0` money.

Where the sources disagree, this project chooses:

| Topic | Microsoft skill | SQLBI | Here |
|---|---|---|---|
| Table quotes | always | only when required | always (and the BPA rule agrees) |
| Variables | `_` prefix | PascalCase, last one `Result` | `_PascalCase`, last one `_Result` |
| Measure variants | `Revenue (YTD)` | `Sales Amount YTD` | parentheses; existing names are kept because report visuals bind by name |

Example:

```dax
At-Risk MRR =
VAR _Threshold = [At-Risk Score Threshold]
VAR _Result =
    CALCULATE (
        [MRR],
        KEEPFILTERS ( 'fact_customer'[Churn] = 0 ),
        KEEPFILTERS ( 'fact_customer'[Churn Score] >= _Threshold )
    )
RETURN
    _Result
```

## 2. Descriptor (measure description)

Three lines. AI tools such as Copilot read only about the first 200 characters, so the first line carries the meaning.

```
<What it measures, in business words>. <Unit>; <higher is better | higher is worse | neutral>.
Formula: <plain-language formula naming the measures it uses>.
<When to use it instead of a similar measure, or a caveat>.
```

## 3. Taxonomy (annotations)

Each measure carries `KPI_*` annotations in the model. They travel with the TMDL in Git and are the single source for the catalog.

| Annotation | Meaning | Values | Purview |
|---|---|---|---|
| `KPI_Id` | Stable ID; never reused, survives renames | `TELCO-SS-NN` (`CB` customer base, `CH` churn, `RV` revenue, `LV` lifetime value, `AR` at risk, `HP` helper) | custom attribute |
| `KPI_Domain` | Business domain | `Customer Retention` | governance domain |
| `KPI_Subject` | Subject area; equals the display folder | `Customer Base`, `Churn`, `Revenue`, `Lifetime Value`, `At Risk`, `Report Helper` | parent term |
| `KPI_Class` | Calculation pattern | `Base`, `Filtered`, `Ratio`, `Benchmark`, `Variance`, `Parameter`, `Helper` | custom attribute |
| `KPI_Tier` | Importance | `Primary` (headline KPI), `Supporting`, `Technical` (hidden) | custom attribute |
| `KPI_Unit` | Unit of the result | e.g. `customers`, `%`, `USD per month`, `percentage points` | custom attribute |
| `KPI_Polarity` | Direction of good | `Higher is better`, `Higher is worse`, `Neutral` | custom attribute |
| `KPI_Grain` | Lowest level it is valid at | `Customer`, `Model` | custom attribute |
| `KPI_FilterBehavior` | Reaction to slicers | `Respects filters`, `Ignores all filters`, `Constant` | custom attribute |
| `KPI_Relations` | How it uses other measures | `role:Measure; role:Measure` | related terms |
| `KPI_Synonyms` | Other names people use | `;`-separated | synonyms |
| `KPI_Acronyms` | Acronyms | `;`-separated | acronyms |
| `KPI_Status` | Lifecycle | `Draft`, `Approved`, `Deprecated` | term status |

**Relation roles** (from the point of view of the measure being described):

| Role | The related measure is... | Example |
|---|---|---|
| `base` | evaluated with an extra filter | `MRR Lost` = `base:MRR` |
| `numerator`, `denominator` | a side of the ratio | `Churn Rate` = `numerator:Churned Customers; denominator:Customers` |
| `unfiltered` | evaluated with all filters removed | `Company Churn Rate` = `unfiltered:Churn Rate` |
| `value`, `benchmark` | compared with a reference | `Churn Rate Gap (pp)` = `value:Churn Rate; benchmark:Company Churn Rate` |
| `threshold` | a business parameter used as a cut-off | `At-Risk Customers` = `threshold:At-Risk Score Threshold` |

## 4. Keeping it current

1. Create or change the measure in Power BI Desktop, or through the modeling tools, following sections 1 to 3, then save.
2. Run `node tools/kpi_catalog.js` from the project folder. It rebuilds `docs/kpi-catalog.md`, `docs/kpi-catalog.json` and `docs/purview-glossary-terms.csv`.
3. Commit the model and the regenerated files together.

The script stops with an error when:
- a description or a required annotation is missing;
- a value is outside the lists above;
- an ID is duplicated;
- the display folder differs from the subject;
- `KPI_Relations` disagrees with the measures the DAX actually references.

`node tools/kpi_catalog.js --check` also fails when the committed catalog is out of date, so a CI pipeline can enforce it.

## 5. Purview and the OneLake catalog

- **Retirement:** Microsoft is retiring Purview Data Governance (Unified Catalog and Data Map). Existing accounts stay in maintenance until November 12, 2027, and governance moves to the Fabric OneLake catalog. Keeping the definitions in the model, rather than in a catalog, keeps them portable.
- **OneLake catalog:** it reads the semantic model's own metadata, including the measure descriptions.
- **Purview import (preview):** a governance domain's glossary can import `docs/purview-glossary-terms.csv`.
  - Columns A to F are `name`, `description`, `owners`, `experts`, `acronyms` and `resources`. From column G on come custom attributes, which an admin must create first with the same names.
  - `owners` is required (same-tenant emails): pass `--owner <email>`.
  - A file holds at most 1,000 rows. Terms arrive as Draft, and an import cannot update existing terms; change those with bulk edit.
  - Parent term (`KPI_Subject`) and related terms (`KPI_Relations`) are also set with bulk edit.
  - Report helpers are left out of the export.
