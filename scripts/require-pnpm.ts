// prepublishOnly guard: only pnpm applies publishConfig.exports and publishConfig.bin, which swap the workspace's
// TypeScript source entries for dist/. `npm publish` keeps the source entries, and the package installs broken.
const agent = process.env.npm_config_user_agent ?? ''
if (!agent.startsWith('pnpm/')) {
  console.error(`Publish with pnpm, not ${agent.split(' ')[0] || 'this client'}: see docs/releasing.md.`)
  process.exit(1)
}
