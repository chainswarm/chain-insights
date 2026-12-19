// The blocks a refused family was behind, read from the server's words: a
// whole number of digits only, at most 12 of them; anything else leaves the
// field out rather than read a wrong number.
import { describe, expect, it } from 'vitest'
import { blocksBehind } from '../src/mcp/result/build.js'

describe('blocks_behind', () => {
  it.each([
    ['family_behind: the dex family is 9975422 blocks behind the head, above the search limit 100000.', 9_975_422],
    ['Query execution failed: family_behind: the money family is 1 block behind the head.', 1],
    ['family_behind: 999999999999 blocks behind', 999_999_999_999],
  ])('reads %s', (reason, blocks) => {
    expect(blocksBehind('family_behind', reason)).toBe(blocks)
  })

  it.each([
    'family_behind: the dex family is 12,34 blocks behind the head.',
    'family_behind: the dex family is -5 blocks behind the head.',
    'family_behind: the dex family is 1234567890123 blocks behind the head.',
    'family_behind: the dex family is 12.5 blocks behind the head.',
    'family_behind: the dex family is behind the head.',
  ])('leaves out %s', (reason) => {
    expect(blocksBehind('family_behind', reason)).toBeNull()
  })

  it('reads only a family_behind refusal', () => {
    expect(blocksBehind('query_timeout', 'the read is 5 blocks behind')).toBeNull()
  })
})
