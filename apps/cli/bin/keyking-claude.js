#!/usr/bin/env node

import { main } from "../src/index.js";

const args = ["claude", ...process.argv.slice(2)];
main(args);
