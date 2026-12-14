# docs

Three documents from the design process are committed here. They follow the order **spec -> design -> tickets -> implement**.

| File | What it is |
|---|---|
| [`1.req/requirements.md`](1.req/requirements.md) | The spec: scope, glossary, use cases (UC-xxx-xx), how each of the 16 product rules is read, observations on the sample data, and the list of open questions and interpretations (TBD-xx) |
| [`2.design/design-check.md`](2.design/design-check.md) | The design decisions D-01 to D-15 (background, decision, cost), the known gaps, and a table tracing each rule to the constraint, function and test that guard it |
| [`3.coding/tasks.md`](3.coding/tasks.md) | The work breakdown into sessions (T01 to T21) with priorities, order and definitions of done |

**The code is the source of truth.** If a document here disagrees with `src/`, `migrations/` or the tests, the code is right. The business rules themselves are in `PRODUCT_RULES.md`, and the root `README.md` summarises the decisions.

The other design working notes (use-case descriptions, data models, service and workflow details, page designs, the build log) stayed local and are not committed. `tasks.md` still lists them in its per-task "Read" lists as a record of how the work was split.
