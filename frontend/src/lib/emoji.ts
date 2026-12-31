// A symbol opening a name (an emoji and its modifiers, or a plain sign such as ◫), then a space.
const LEADING = /^((?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{So})[\p{Emoji_Modifier}\p{Extended_Pictographic}\p{Regional_Indicator}\u200d\ufe0f]*)\s+(?=\S)/u

/** "🏝️ Trip" → ["🏝️", "Trip"]: lists give the emoji a column of its own. */
export function splitEmoji(name: string): [emoji: string, rest: string] {
  const m = LEADING.exec(name)
  return m ? [m[1], name.slice(m[0].length)] : ['', name]
}
