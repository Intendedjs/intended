import { feature, intent } from 'intended'
feature('stuck', async () => { await new Promise(() => {}); intent('never', () => {}) })
