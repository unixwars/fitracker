// The dev server of the snapshot tool (main.ts). Never part of the app build.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { SNAPSHOT_FILE } from '../../src/lib/snapshotFile.ts'

const ORIGIN = 'http://localhost:5173' // the origin the OAuth client allows in development
const root = fileURLToPath(new URL('.', import.meta.url))
const repo = fileURLToPath(new URL('../..', import.meta.url))
const target = fileURLToPath(new URL(`../../public/${SNAPSHOT_FILE}`, import.meta.url))

export default defineConfig({
  root,
  envDir: repo,
  server: { port: 5173, strictPort: true, host: 'localhost', fs: { allow: [repo] } },
  plugins: [{
    name: 'save-snapshot',
    configureServer(server) {
      server.middlewares.use('/save', (req, res) => {
        if (req.method !== 'POST' || req.headers.origin !== ORIGIN) return void res.writeHead(403).end()
        const parts: Buffer[] = []
        req.on('data', (part: Buffer) => parts.push(part))
        req.on('end', () => { writeFileSync(target, Buffer.concat(parts)); res.end() })
      })
    },
  }],
})
