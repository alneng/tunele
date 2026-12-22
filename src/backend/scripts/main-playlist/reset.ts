import { runReset } from "./cli";

runReset(process.argv.slice(2)).then((code) => process.exit(code));
