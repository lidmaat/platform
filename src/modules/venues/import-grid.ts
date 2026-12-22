import { z } from "zod";
import { MAX_NAME_LENGTH } from "@/core/constants";
import { isSafeText } from "@/core/text";
import { DEFAULT_ROW_PITCH, DEFAULT_SEAT_WIDTH, LAYOUT_VERSION, type Layout, type Seat, type Table } from "@/seating/layout";

// Imports a plan drawn as a grid of cells (the format of the toneelschool's old system,
// src/seating/fixtures/tsjb-grid.json):
//
//   { "info": { "naam": "Zaalplan 1", "totalrows": 12, "totalcols": 13 },
//     "TLayout": [ [ ["J5", "J6", …], ["K5", …] ],   ← one row, as blocks side by side
//                  [ ["J1", "J2", "JTL", "JTR", "J3", "J4"], … ], … ] }
//
// "J5" = seat 5 at table J, "JTL"/"JTR" = the left/right half of table J, "" = empty.
// Blocks are separated by one empty column (the aisle). The stage is below the last row.

const GridSchema = z.object({
  info: z.object({
    naam: z.string().max(200).optional(),
    totalrows: z.number().int().positive().max(200).optional(),
    totalcols: z.number().int().positive().max(200).optional(),
  }),
  TLayout: z.array(z.array(z.array(z.string().max(20)).max(100)).max(20)).max(200),
});

/** Where: a cell (row and column count from 1, with what it says) or a table letter. */
export type GridImportError =
  { code: "unknown_cell" | "duplicate_seat"; row: number; column: number; cell: string } | { code: "table_incomplete"; table: string };

export class GridImportFailed extends Error {
  constructor(public readonly problems: GridImportError[]) {
    super(problems.map((p) => ("table" in p ? `${p.code} (table ${p.table})` : `${p.code} (${p.row}:${p.column})`)).join(", "));
  }
}

/** Grid cell size in cm (a seat with some room); seats sit in the middle of their cell. */
const CELL = 60;
const MARGIN = 60;
const SEAT = /^([A-Za-z]+)(\d+)$/;
const TABLE = /^([A-Za-z]+)T([LR])$/;
const DEFAULT_ZONE = "standaard";

/** The file's name for the plan, when it is one the editor would accept; else none (the default is used). */
function nameOf(naam: string | undefined): string | undefined {
  const name = naam?.trim();
  return name && name.length <= MAX_NAME_LENGTH && isSafeText(name) ? name : undefined;
}

export function importGridLayout(input: unknown): { name: string; layout: Layout } {
  const grid = GridSchema.parse(input);
  const problems: GridImportError[] = [];
  const tables = new Map<string, { seats: Seat[]; halves: { side: "L" | "R"; col: number; row: number }[] }>();
  const seen = new Set<string>();
  let columns = 0;

  grid.TLayout.forEach((blocks, row) => {
    let col = 0;
    blocks.forEach((cells, b) => {
      if (b > 0) col++; // the aisle between blocks
      cells.forEach((raw) => {
        const cell = raw.trim();
        const at = { row: row + 1, column: col + 1, cell: cell.slice(0, 20) };
        const seat = SEAT.exec(cell);
        const half = TABLE.exec(cell);
        if (seat) {
          const letter = seat[1]!.toUpperCase();
          const label = `${letter}${Number(seat[2])}`;
          if (seen.has(label)) problems.push({ code: "duplicate_seat", ...at });
          seen.add(label);
          const table = tables.get(letter) ?? { seats: [], halves: [] };
          table.seats.push({ key: label, label, x: MARGIN + col * CELL + CELL / 2, y: MARGIN + row * CELL + CELL / 2, zone: DEFAULT_ZONE });
          tables.set(letter, table);
        } else if (half) {
          const letter = half[1]!.toUpperCase();
          const table = tables.get(letter) ?? { seats: [], halves: [] };
          table.halves.push({ side: half[2] as "L" | "R", col, row });
          tables.set(letter, table);
        } else if (cell !== "") {
          problems.push({ code: "unknown_cell", ...at });
        }
        col++;
      });
    });
    columns = Math.max(columns, col);
  });

  const groups: Table[] = [];
  for (const [letter, table] of [...tables].sort(([a], [b]) => a.localeCompare(b))) {
    const left = table.halves.find((h) => h.side === "L");
    const right = table.halves.find((h) => h.side === "R");
    if (!left || !right || left.row !== right.row) {
      problems.push({ code: "table_incomplete", table: letter });
      continue;
    }
    const x0 = MARGIN + Math.min(left.col, right.col) * CELL + 6;
    const x1 = MARGIN + (Math.max(left.col, right.col) + 1) * CELL - 6;
    groups.push({
      kind: "table",
      key: `table-${letter}`,
      label: letter,
      shape: { type: "rect", x: x0, y: MARGIN + left.row * CELL + 9, width: x1 - x0, height: CELL - 18 },
      // Seats in reading order (top to bottom, left to right) for lists and tickets.
      seats: table.seats.sort((a, b) => a.y - b.y || a.x - b.x),
    });
  }
  if (problems.length) throw new GridImportFailed(problems);

  const rows = grid.TLayout.length;
  const width = MARGIN * 2 + columns * CELL;
  const stageTop = MARGIN + rows * CELL + CELL / 2;
  return {
    name: nameOf(grid.info.naam) ?? "Zaalplan",
    layout: {
      version: LAYOUT_VERSION,
      width,
      height: stageTop + CELL * 2 + MARGIN,
      zones: [{ key: DEFAULT_ZONE, name: { nl: "Standaard", en: "Standard" }, color: "#0e5a66" }],
      sections: [{ key: "zaal", label: { nl: "Zaal", en: "Hall" }, groups }],
      shapes: [],
      // Against the bottom wall, the audience above it.
      stage: {
        shape: "rect",
        x: width / 2,
        y: stageTop + CELL * 2,
        width: width - MARGIN * 2,
        depth: CELL * 2,
        facing: "up",
        label: { nl: "Podium", en: "Stage" },
      },
      defaults: { seatWidth: DEFAULT_SEAT_WIDTH, rowPitch: DEFAULT_ROW_PITCH },
    },
  };
}
