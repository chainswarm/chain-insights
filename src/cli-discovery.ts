import type { Command } from 'commander'

// Only a path composed entirely of command names can request implicit help.
// Leave options, positionals, unknown names and explicit help to Commander.
export function needsHelp(root: Command, args: readonly string[]): boolean {
  let command = root
  for (const token of args) {
    const child = command.commands.find((entry) =>
      entry.name() === token || entry.aliases().includes(token)
    )
    if (!child) return false
    command = child
  }

  // These commands accept alternative inputs which are individually optional.
  const path = [command.parent?.name(), command.name()].join(' ')
  if (['wallet topup', 'wallet import', 'credits buy', 'mining delete'].includes(path)) return true
  return (
    (command.commands.length > 0 && command.name() !== 'privacy') ||
    command.registeredArguments.some((argument) => argument.required) ||
    command.options.some((option) => option.mandatory)
  )
}
