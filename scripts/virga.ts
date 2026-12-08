import { main } from '../packages/server/src/cli.js'

process.exitCode = await main(process.argv.slice(2))
