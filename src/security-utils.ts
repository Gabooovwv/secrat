export function integer(name: string, value: number, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError("Invalid security setting: " + name);
  }
  return value;
}

export function history<T>(limit: number) {
  const values: T[] = [];
  let cursor = 0;
  return {
    add(value: T) {
      if (!limit) return;
      values[cursor] = value;
      cursor = (cursor + 1) % limit;
    },
    read: () => values.slice(cursor).concat(values.slice(0, cursor)),
  };
}
