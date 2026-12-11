import { Text } from "ink";
import { memo } from "react";
import { type Row, fit } from "../text/segments.js";

/** Prints one pre-laid-out row, padded to exactly `width` columns. */
export const RowLine = memo(function RowLine({ row, width }: { row: Row; width: number }) {
  const segs = fit(row.segs, width, row.bg);
  return (
    <Text wrap="truncate">
      {segs.map((s, i) => (
        <Text
          key={i}
          color={s.fg}
          backgroundColor={s.bg ?? row.bg}
          bold={s.bold}
          italic={s.italic}
          underline={s.underline}
          strikethrough={s.strike}
        >
          {s.text}
        </Text>
      ))}
    </Text>
  );
});

export function Rows({ rows, width, height, bg }: { rows: Row[]; width: number; height: number; bg?: string }) {
  const out = rows.slice(0, height);
  while (out.length < height) out.push({ segs: [], bg });
  return (
    <>
      {out.map((r, i) => (
        <RowLine key={i} row={r.bg || !bg ? r : { ...r, bg }} width={width} />
      ))}
    </>
  );
}
