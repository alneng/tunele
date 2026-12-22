import { chunks } from "@/db/batch";

describe("chunks", () => {
  it.each([
    { rows: 0, size: 3, expected: [] },
    { rows: 3, size: 3, expected: [[0, 3]] },
    {
      rows: 7,
      size: 3,
      expected: [
        [0, 3],
        [3, 3],
        [6, 1],
      ],
    },
  ])(
    "splits $rows rows into slices of $size with their start index",
    ({ rows, size, expected }) => {
      const input = Array.from({ length: rows }, (_, i) => i);

      const slices = [...chunks(input, size)];

      expect(slices.map(([start, slice]) => [start, slice.length])).toEqual(expected);
      expect(slices.flatMap(([, slice]) => slice)).toEqual(input);
    },
  );

  it.each([0, -1, 1.5])("rejects a chunk size of %p instead of looping forever", (size) => {
    expect(() => [...chunks([1, 2], size)]).toThrow(RangeError);
  });
});
