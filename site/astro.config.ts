import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'

const GITHUB = 'https://github.com/intendedjs/intended'

export default defineConfig({
  site: 'https://intendedjs.com',
  integrations: [
    starlight({
      title: 'Intended',
      description: 'A TypeScript test framework where state flows through typed context, scenarios run in parallel safely, and output is built for people and AI agents.',
      logo: { light: './src/assets/wordmark-light.svg', dark: './src/assets/wordmark-dark.svg', replacesTitle: true },
      favicon: '/favicon.svg',
      social: [{ icon: 'github', label: 'GitHub', href: GITHUB }],
      // Pages are files in the repository (see src/repo-docs.ts); their paths there are relative to this folder.
      editLink: { baseUrl: `${GITHUB}/edit/main/site/` },
      customCss: ['./src/styles/custom.css'],
      components: {
        Footer: './src/components/Footer.astro',
        Head: './src/components/Head.astro',
      },
      sidebar: [
        { label: 'Start here', items: [{ slug: 'why-intended' }, { slug: 'getting-started' }, { slug: 'writing-intents' }] },
        {
          label: 'Guides',
          items: [{ slug: 'assertions' }, { slug: 'configuration' }, { slug: 'cli' }, { slug: 'agents' }, { slug: 'vscode', label: 'VS Code' }, { slug: 'jetbrains', label: 'JetBrains' }, { slug: 'migrating', label: 'Migrating from Jest, Vitest or Mocha' }],
        },
        {
          label: 'Packages',
          items: [
            { slug: 'packages/playwright', label: '@intendedjs/playwright' },
            { slug: 'packages/http', label: '@intendedjs/http' },
            { slug: 'packages/mcp', label: '@intendedjs/mcp' },
          ],
        },
        { label: 'Example', items: [{ slug: 'shop-example', label: 'The shop' }] },
        {
          label: 'Design',
          collapsed: true,
          items: [{ slug: 'architecture' }, {
              label: 'Decisions',
              items: [
                { slug: 'decisions', label: 'Decision log' },
                ...['0001-chained-builder-api', '0002-plain-object-merge-rule', '0003-event-stream-is-the-only-interface', '0004-workers-keep-registries', '0005-node-22-type-stripping'].map((adr) => ({ slug: `decisions/${adr}` })),
              ],
            }],
        },
      ],
    }),
  ],
})
