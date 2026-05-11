/**
 * Removes JSONC comments without touching comment-like text inside strings.
 * This parser is deliberately small because workspace config needs JSONC
 * ergonomics but not the full JSONC AST/editing surface.
 */
function stripJsonComments(text: string): string {
  let result = ''
  let inString = false
  let escaped = false
  let inLineComment = false
  let inBlockComment = false

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    const nextCharacter = text[index + 1]

    if (inLineComment) {
      if (character === '\n') {
        inLineComment = false
        result += character
      }
      continue
    }

    if (inBlockComment) {
      if (character === '*' && nextCharacter === '/') {
        inBlockComment = false
        index += 1
      }
      continue
    }

    if (inString) {
      result += character
      if (escaped) {
        escaped = false
      } else if (character === '\\') {
        escaped = true
      } else if (character === '"') {
        inString = false
      }
      continue
    }

    if (character === '"') {
      inString = true
      result += character
      continue
    }

    if (character === '/' && nextCharacter === '/') {
      inLineComment = true
      index += 1
      continue
    }

    if (character === '/' && nextCharacter === '*') {
      inBlockComment = true
      index += 1
      continue
    }

    result += character
  }

  return result
}

/** Removes trailing commas while preserving comma characters inside strings. */
function stripTrailingCommas(text: string): string {
  let result = ''
  let inString = false
  let escaped = false

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]

    if (inString) {
      result += character
      if (escaped) {
        escaped = false
      } else if (character === '\\') {
        escaped = true
      } else if (character === '"') {
        inString = false
      }
      continue
    }

    if (character === '"') {
      inString = true
      result += character
      continue
    }

    if (character !== ',') {
      result += character
      continue
    }

    let lookahead = index + 1
    while (lookahead < text.length && /\s/.test(text[lookahead])) {
      lookahead += 1
    }

    if (text[lookahead] === '}' || text[lookahead] === ']') {
      continue
    }

    result += character
  }

  return result
}

/** Parses the JSONC subset accepted by agentplan config files. */
function parseJsonc<T>(text: string): T {
  return JSON.parse(stripTrailingCommas(stripJsonComments(text)))
}

export { parseJsonc, stripJsonComments }
