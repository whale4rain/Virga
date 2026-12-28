import { main } from '../packages/desk-eval/src/cli.js'

process.exitCode = await main(process.argv.slice(2))
