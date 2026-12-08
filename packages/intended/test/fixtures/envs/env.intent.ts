import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { db, notConfigured, scratch, server } from './support.ts'

for (let i = 1; i <= 3; i++)
  intent(`uses every scope ${i}`)
    .given(server)
    .and(db)
    .and(scratch)
    .then('handles are typed and present', ({ server, db, scratch }) => {
      expect(server.url).toBe('http://127.0.0.1:9')
      expect(db.name).toMatch(/^db_\d$/)
      expect(scratch.ns).toMatch(/^ns/)
    })

intent('attaches an artifact')
  .given(scratch)
  .then('writes and attaches a file', ({ scratch }, t) => {
    const path = join(scratch.root, `${scratch.ns}.txt`)
    writeFileSync(path, 'evidence')
    t.attach('evidence', path, 'text/plain')
    throw new Error('fail so the artifact is reported')
  })

intent('run environment missing from config').given(notConfigured).then('unreached', () => {})
