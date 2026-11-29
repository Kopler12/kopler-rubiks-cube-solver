# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)

A two-phase Rubik's Cube solver for the make.fun competition
**"Build the best Rubik's Cube solver, 29 November 2026"**.
One program answers 10 scrambled cubes in a single run, with solutions
as short as possible in the half-turn metric.

## How it works

The solver is Herbert Kociemba's two-phase algorithm, implemented from
scratch in a single `main.ts` (plain JavaScript, no dependencies):

- **Phase 1** drives the cube into the subgroup G1 (all corners and edges
  oriented, UD-slice edges in their slice) with an IDA\* search. The
  search is guided by pairwise pruning tables — (twist, flip),
  (twist, slice) and (flip, slice) — which see most of the ~10-move
  distance to G1 right at the root.
- **Phase 2** finishes inside G1 using only quarter turns of U/D and half
  turns of the other faces, guided by corner/edge/slice permutation
  tables (including (corner, slice) and (edge, slice) pairs), with
  iterative deepening so the shortest finish for each G1 state is found
  first.
- **All tables are generated at runtime** from the solved cube by
  breadth-first search. The repository ships no lookup data at all, which
  keeps it far under the 1 MiB limit (about 25 KB).
- The search is **budgeted in counted nodes, never by the clock**, so two
  runs on the same set write byte-identical answers. Pass 1 gets every
  cube to 20 moves; pass 2 spends the remaining node budget on 19-move
  attempts, in cube order.

## Running it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for every instance and writes
`/output/<id>/solution.txt` (moves separated by spaces). The directories
can be overridden with `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`, as the
kit's starter does. Node 22 or later, no install step, no network.

## Practice-set results

On the kit's practice set (10 cubes, scramble lengths 16–18, par 14–16):

| instance | moves | points |
|----------|-------|--------|
| i001 | 20 | 592 |
| i002 | 20 | 650 |
| i003 | 20 | 592 |
| i004 | 21 | 556 |
| i005 | 20 | 712 |
| i006 | 20 | 592 |
| i007 | 20 | 592 |
| i008 | 19 | 699 |
| i009 | 20 | 712 |
| i010 | 20 | 650 |

**Score: 634,617 / 1,000,000** (house baseline two-phase 1.0.0 scores
564,967 on the same set). Runtime is about 26 s on one CPU, inside the
60-second wall budget, and the run is deterministic.

## License

MIT — see [LICENSE](LICENSE).
