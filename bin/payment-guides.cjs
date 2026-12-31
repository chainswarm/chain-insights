'use strict'

// A host indexes SKILL.md. Deactivate only a stamped, unchanged former guide
// after its replacement is available. Preserve the directory and any extra files.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const previous = new Set([
  '27be705a2a0fd4a602e80bdc370964caef8a27ecaedc0493c5fa993069628e1a',
  '2fc1df23544b7a4867784b1c941e4bce0129f3f18f77f4ce6f84cbd6734b411e',
  '3f469aae32f412616370c0ea3bff928f84afe13fe59232e4ab2a711e632a956d',
  '9375725cb74bf3b564d37334cfe1e3d9ee162697e7b6c1aeab68fe74fb0ebd52',
  '98dcb52d4d0daa30c96e15e860ce348227dfd0bd3a1e1513a88a7f4ed10f6687',
  'b5a1f28394d7f9841767235ec397e4ad50c1b63c7e8997117749512e32732973',
])
const earlierCandidate = {
  'chain-insights-cypher': 'ca83d162fc4c176ee5f397011cf6e6dc7a96286c50b1873a4f4f44186e6bcaf6',
  'chain-insights-aml-exposure': '6d953802eda4da5eb200aab34195e21d865554b3f53e8a7924047001cd8e0b68',
}

function digest(dir) {
  const file = path.join(dir, 'SKILL.md')
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function needsGuideUpdate(dir, version) {
  const old = earlierCandidate[path.basename(dir)]
  return version === '0.131.0' && !!old && digest(dir) === old
}

// This name is new in 0.131.0. No earlier release owns an existing
// directory under that name, even if it includes a version file.
function preserveGuide(dir, version) {
  return version === '0.131.0' && path.basename(dir) === 'chain-insights-aml-money-trail' &&
    !!fs.lstatSync(dir, { throwIfNoEntry: false })
}

function retirePreviousGuide(target, sourceDir) {
  const old = path.join(target, 'chain-insights-aml-evidence')
  const replacement = 'chain-insights-aml-money-trail'
  try {
    if (!previous.has(digest(old))) return
    const stamp = path.join(old, '.chain-insights-version')
    if (!fs.lstatSync(stamp).isFile() || !/^0\.(?:(?:128|129)\.[01]|(?:130|131)\.0)$/.test(fs.readFileSync(stamp, 'utf8').trim())) return
    const installed = digest(path.join(target, replacement))
    if (!installed || installed !== digest(path.join(sourceDir, replacement))) return
    const guide = path.join(old, 'SKILL.md')
    const backup = guide + '.previous'
    try {
      fs.copyFileSync(guide, backup, fs.constants.COPYFILE_EXCL)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    // A previous run may have stopped after creating the backup.
    if (!fs.lstatSync(backup).isFile() || !fs.readFileSync(backup).equals(fs.readFileSync(guide))) return
    fs.unlinkSync(guide)
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EEXIST') throw error
  }
}

module.exports = { preserveGuide, needsGuideUpdate, retirePreviousGuide }
