import { feature } from 'intended'
feature('broken', async () => { await null; throw new Error('could not load users') })
