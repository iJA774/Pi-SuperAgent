# Task workflow

Track development tasks as GitHub issues. Take one issue at a time through grooming, implementation, and QA. Read the acceptance criteria before starting work and read them again before closing the issue.

## Roles

1. The [Product Manager](team/pm.md) grooms the issue before implementation. The groomed issue follows the [four-section task template](task-template.md).
2. The [Software Engineer](team/software-engineer.md) implements the groomed issue, tests the change, and leaves the issue open with a summary for QA.
3. The [QA Engineer](team/qa-engineer.md) checks the running result against each acceptance criterion and posts a PASS or FAIL verdict on the issue.

## Orchestrator

The main session is the orchestrator. It launches the PM, the engineer, and QA as subagents and passes the issue between them. It does not groom, implement, or test the task itself.

## Lifecycle

1. The orchestrator picks the next open GitHub issue from the backlog.
2. The PM grooms the issue.
3. The engineer implements the groomed issue, using the QA comment as input on a retry.
4. QA verifies the result against the acceptance criteria and posts a verdict on the issue.
5. On `FAIL`, the orchestrator returns the same issue to step 3 with the QA comment. The revised work goes through QA again.
6. On `PASS`, the orchestrator rereads the acceptance criteria and closes the issue.
7. Repeat from step 1 until the backlog has no open issues.

## Rules

- Every issue must go through PM grooming before its first implementation.
- The engineer leaves the issue open.
- QA reports its `PASS` or `FAIL` verdict and supporting evidence in a comment. QA does not fix the code.
- Only the orchestrator closes the issue, and only after QA posts `PASS`.
