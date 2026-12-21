#!/usr/bin/env node
import { main, defaultIo } from '../dist/cli.js';

process.exitCode = await main(process.argv.slice(2), defaultIo());
