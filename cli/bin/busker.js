#!/usr/bin/env node
import { run } from "../src/cli.mjs";

process.exit(run(process.argv.slice(2)));
