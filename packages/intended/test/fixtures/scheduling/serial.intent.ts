import { intent } from 'intended'
import { track } from './track.ts'
intent('runs alone', { tags: ['serial'] }).when('works', (_, t) => track(t, 100))
