import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export type Plan = 'free' | 'pro'
type User = { email: string; password: string; plan: Plan; logins: number }
type Item = { productId: string; qty: number }
type Order = { id: string; email: string; items: Item[]; subtotal: number; discount: number; total: number }

export const PRODUCTS = [
  { id: 'mug', name: 'Enamel mug', price: 1800 },
  { id: 'tee', name: 'Logo tee', price: 2600 },
  { id: 'cap', name: 'Canvas cap', price: 2200 },
] as const

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function priceCart(items: Item[], plan: Plan) {
  const subtotal = items.reduce((sum, i) => sum + PRODUCTS.find((p) => p.id === i.productId)!.price * i.qty, 0)
  const discount = plan === 'pro' ? Math.round(subtotal * 0.1) : 0
  return { subtotal, discount, total: subtotal - discount }
}

/** In-memory shop. Every record hangs off a user's email, so tests that namespace emails never collide. */
export function createShop(): Server {
  const users = new Map<string, User>()
  const sessions = new Map<string, string>()
  const carts = new Map<string, Item[]>()
  const orders = new Map<string, Order>()

  const page = (title: string, body: string, user?: User) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Intended Shop</title>
<style>
  :root { --ink: #1c1917; --muted: #78716c; --line: #e7e5e4; --accent: #0f766e; --bg: #fafaf9; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: var(--bg); }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 16px 24px; border-bottom: 1px solid var(--line); background: #fff; }
  header a.brand { font-weight: 700; color: var(--ink); text-decoration: none; }
  nav { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-width: 0; }
  nav .muted { overflow-wrap: anywhere; }
  nav a { color: var(--ink); }
  main { max-width: 720px; margin: 32px auto; padding: 0 24px; }
  h1 { font-size: 28px; line-height: 1.2; margin: 0 0 24px; }
  form.stack { display: grid; gap: 12px; max-width: 360px; }
  label { display: grid; gap: 4px; font-weight: 600; font-size: 14px; }
  input { font: inherit; padding: 8px 12px; border: 1px solid var(--line); border-radius: 6px; }
  button { font: inherit; font-weight: 600; padding: 8px 16px; border: 0; border-radius: 6px; background: var(--accent); color: #fff; cursor: pointer; }
  button.link { background: none; color: var(--ink); padding: 0; font-weight: 400; text-decoration: underline; }
  ul.products { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
  ul.products li { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 16px; background: #fff; border: 1px solid var(--line); border-radius: 8px; }
  table { width: 100%; border-collapse: collapse; background: #fff; }
  th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line); }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .alert { padding: 12px 16px; border-radius: 6px; background: #fef2f2; color: #991b1b; }
  .status { padding: 12px 16px; border-radius: 6px; background: #f0fdfa; color: var(--accent); font-weight: 600; }
  .muted { color: var(--muted); }
</style>
</head>
<body>
<header>
  <a class="brand" href="/">Intended Shop</a>
  <nav aria-label="Main">
    <a href="/products">Products</a>
    <a href="/cart">Cart</a>
    ${user ? `<span class="muted">${esc(user.email)}${user.plan === 'pro' ? ' · Pro' : ''}</span><form method="post" action="/logout"><button class="link">Log out</button></form>` : '<a href="/login">Log in</a>'}
  </nav>
</header>
<main>
${body}
</main>
</body>
</html>`

  const send = (res: ServerResponse, status: number, html: string) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
  }
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  const redirect = (res: ServerResponse, to: string, cookie?: string) => {
    res.writeHead(303, { location: to, ...(cookie ? { 'set-cookie': cookie } : {}) })
    res.end()
  }
  const readBody = (req: IncomingMessage) =>
    new Promise<Record<string, string>>((resolve) => {
      let raw = ''
      req.on('data', (d: Buffer) => (raw += d))
      req.on('end', () => {
        if ((req.headers['content-type'] ?? '').includes('json')) return resolve(raw ? (JSON.parse(raw) as Record<string, string>) : {})
        resolve(Object.fromEntries(new URLSearchParams(raw)))
      })
    })
  const currentUser = (req: IncomingMessage) => {
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    const email = sid && sessions.get(sid)
    return email ? users.get(email) : undefined
  }
  const login = (email: string, password: string) => {
    const user = users.get(email)
    if (!user || user.password !== password) return undefined
    user.logins++
    const sid = randomUUID()
    sessions.set(sid, email)
    return `sid=${sid}; HttpOnly; Path=/; SameSite=Lax`
  }

  const loginForm = (error?: string, next = '/products') =>
    page(
      'Log in',
      `<h1>Log in</h1>
${error ? `<p class="alert" role="alert">${esc(error)}</p>` : ''}
<form class="stack" method="post" action="/login">
  <input type="hidden" name="next" value="${esc(next)}">
  <label>Email <input name="email" type="email" autocomplete="username" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
  <button>Log in</button>
</form>`,
    )

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://shop')
    const route = `${req.method} ${url.pathname}`
    const user = currentUser(req)

    // JSON API (seeding and service-level tests)
    if (route === 'GET /api/health') return json(res, 200, { ok: true })
    if (route === 'POST /api/users') {
      const { email, password, plan = 'free' } = await readBody(req)
      if (!email || !password || (plan !== 'free' && plan !== 'pro')) return json(res, 400, { error: 'email, password and plan (free|pro) are required' })
      if (users.has(email)) return json(res, 409, { error: 'user exists' })
      users.set(email, { email, password, plan, logins: 0 })
      return json(res, 201, { email, plan })
    }
    if (route === 'POST /api/login') {
      const { email = '', password = '' } = await readBody(req)
      const cookie = login(email, password)
      if (!cookie) return json(res, 401, { error: 'invalid credentials' })
      res.setHeader('set-cookie', cookie)
      return json(res, 200, { email })
    }
    if (route === 'GET /api/me') return user ? json(res, 200, { email: user.email, plan: user.plan, logins: user.logins }) : json(res, 401, { error: 'not logged in' })
    if (route === 'GET /api/orders') {
      if (!user) return json(res, 401, { error: 'not logged in' })
      return json(res, 200, [...orders.values()].filter((o) => o.email === user.email))
    }

    // HTML pages
    if (route === 'GET /')
      return send(res, 200, page('Home', '<h1>Intended Shop</h1><p>Small goods for people who write tests first.</p><p><a href="/products">Browse products</a></p>', user))
    if (route === 'GET /login') return send(res, 200, loginForm(undefined, url.searchParams.get('next') ?? '/products'))
    if (route === 'POST /login') {
      const { email = '', password = '', next = '/products' } = await readBody(req)
      const cookie = login(email, password)
      if (!cookie) return send(res, 401, loginForm('Invalid email or password', next))
      return redirect(res, next.startsWith('/') && !next.startsWith('//') ? next : '/products', cookie)
    }
    if (route === 'POST /logout') return redirect(res, '/', 'sid=; Path=/; Max-Age=0')

    if (!user) return redirect(res, `/login?next=${encodeURIComponent(url.pathname)}`)

    if (route === 'GET /products')
      return send(
        res,
        200,
        page(
          'Products',
          `<h1>Products</h1>
<ul class="products">
${PRODUCTS.map((p) => `  <li><span><strong>${esc(p.name)}</strong> <span class="muted">${money(p.price)}</span></span><form method="post" action="/cart"><input type="hidden" name="productId" value="${p.id}"><button aria-label="Add ${esc(p.name)} to cart">Add to cart</button></form></li>`).join('\n')}
</ul>`,
          user,
        ),
      )
    if (route === 'POST /cart') {
      const { productId = '' } = await readBody(req)
      if (!PRODUCTS.some((p) => p.id === productId)) return send(res, 400, page('Error', '<p class="alert" role="alert">Unknown product</p>', user))
      const cart = carts.get(user.email) ?? []
      const line = cart.find((i) => i.productId === productId)
      if (line) line.qty++
      else cart.push({ productId, qty: 1 })
      carts.set(user.email, cart)
      return redirect(res, '/cart')
    }
    if (route === 'GET /cart') {
      const cart = carts.get(user.email) ?? []
      if (!cart.length) return send(res, 200, page('Cart', '<h1>Your cart</h1><p>Your cart is empty. <a href="/products">Browse products</a></p>', user))
      const { subtotal, discount, total } = priceCart(cart, user.plan)
      const rows = cart
        .map((i) => {
          const p = PRODUCTS.find((x) => x.id === i.productId)!
          return `<tr><td>${esc(p.name)}</td><td class="num">${i.qty}</td><td class="num">${money(p.price * i.qty)}</td></tr>`
        })
        .join('')
      return send(
        res,
        200,
        page(
          'Cart',
          `<h1>Your cart</h1>
<table aria-label="Cart">
  <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th></tr></thead>
  <tbody>${rows}</tbody>
  <tfoot>
    <tr><th colspan="2">Subtotal</th><td class="num" data-testid="subtotal">${money(subtotal)}</td></tr>
    ${discount ? `<tr><th colspan="2">Pro discount</th><td class="num" data-testid="discount">−${money(discount)}</td></tr>` : ''}
    <tr><th colspan="2">Total</th><td class="num" data-testid="total"><strong>${money(total)}</strong></td></tr>
  </tfoot>
</table>
<form method="post" action="/checkout" style="margin-top:16px"><button>Buy</button></form>`,
          user,
        ),
      )
    }
    if (route === 'POST /checkout') {
      const cart = carts.get(user.email) ?? []
      if (!cart.length) return redirect(res, '/cart')
      const order: Order = { id: randomUUID().slice(0, 8), email: user.email, items: cart, ...priceCart(cart, user.plan) }
      orders.set(order.id, order)
      carts.delete(user.email)
      return redirect(res, `/orders/${order.id}`)
    }
    const orderMatch = /^GET \/orders\/([\w-]+)$/.exec(route)
    if (orderMatch) {
      const order = orders.get(orderMatch[1]!)
      if (!order || order.email !== user.email) return send(res, 404, page('Not found', '<h1>Order not found</h1>', user))
      return send(res, 200, page('Order confirmed', `<h1>Thank you</h1><p class="status" role="status">Order confirmed</p><p>Order <strong>${order.id}</strong> · total ${money(order.total)}</p>`, user))
    }
    return send(res, 404, page('Not found', '<h1>Page not found</h1>', user))
  })
}
