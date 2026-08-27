#!/usr/bin/env node

import { main } from "../src/index.js";

const args = ["cursor", ...process.argv.slice(2)];
main(args);
