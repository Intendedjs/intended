import { createShop } from './server.ts'

const port = Number(process.env.PORT ?? 4173)
createShop().listen(port, () => console.log(`Intended Shop on http://localhost:${port}`))
