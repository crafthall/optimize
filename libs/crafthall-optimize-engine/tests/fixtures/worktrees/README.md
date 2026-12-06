# Worktrees fixture

Claude Code project folders of one repository checked out twice and of an unrelated repository whose path starts the
same:

| Folder | Checkout | Requests (input tokens) | Total |
| --- | --- | --- | --- |
| `projects/-work-shop/` | main worktree `/work/shop` | `req_a1` 80, `req_shared` 20 | 100 |
| `projects/-work-shop-wt-b/` | linked worktree `/work/shop-wt-b` | `req_shared` 20 (the same request, resumed there), `req_b1` 40 | 60 |
| `projects/-work-shop-tools/` | unrelated repository `/work/shop-tools` | `req_x` 999 | never read |

With both worktrees selected the total is 100 + 60 − 20 = **140**, whichever worktree the analysis starts from. The
current checkout alone stays 100 (A) or 60 (B). Hand-made records with usage fields only; no prompt text.
