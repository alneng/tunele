import { runLoad } from "./cli";

runLoad(process.argv.slice(2)).then((code) => process.exit(code));
