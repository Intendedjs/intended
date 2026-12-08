import { intent } from 'intended'
import { track } from './track.ts'
for (let i = 1; i <= 3; i++) intent(`c${i}`).when('works', (_, t) => track(t, 60))
