#!/usr/bin/env node
import { startProxy } from '../proxy.js';
import commandLineArgs from 'command-line-args';

const optionDefinitions = [
  { name: 'port', alias: 'p', type: Number, defaultValue: 9432 },
  { name: 'proxyPartial', type: String, defaultValue: '/proxy' },
  { name: 'proxyUrl', type: String },
  { name: 'credentials', type: Boolean, defaultValue: false },
  { name: 'origin', type: String, defaultValue: '*' },
  { name: 'bootstrapCf', type: Boolean, defaultValue: false }
];

try {
  const options = commandLineArgs(optionDefinitions) as any;
  if (!options.proxyUrl) {
    throw new Error('--proxyUrl is required');
  }
  startProxy(
    Number(options.port),
    String(options.proxyUrl),
    String(options.proxyPartial),
    Boolean(options.credentials),
    String(options.origin),
    Boolean(options.bootstrapCf)
  );
} catch (error) {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
}
