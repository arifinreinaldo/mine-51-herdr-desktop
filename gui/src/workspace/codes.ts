const isWordChar = (c: string): boolean => /[\p{L}\p{N}]/u.test(c);

/**
 * One short code for each label, in order: "Field App" gives FA, "herdr" gives HE.
 * A taken code keeps its first character and tries the later characters, then 2 to 9.
 * ponytail: past that, equal labels share a code. Use longer codes if somebody has so many.
 */
export function workspaceCodes(labels: readonly string[]): string[] {
  const used = new Set<string>();
  return labels.map((label) => {
    // Not a plain upper case of the label: "ß" would become two characters.
    const words = (label.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => [...word]);
    const chars = words.flat();
    const first = chars[0] ?? [...label.trim()][0] ?? "?";
    const second = words.length > 1 ? words[1][0] : (chars[1] ?? "");
    const tries = [second, ...chars.slice(1), ..."23456789"].map((c) => first + c);
    const upper = tries.map((code) => [...code].map((c) => (isWordChar(c) ? [...c.toUpperCase()][0] : c)).join(""));
    const code = upper.find((c) => !used.has(c)) ?? upper[0];
    used.add(code);
    return code;
  });
}
