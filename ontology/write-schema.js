// Writes docs/contract/ontology.v1.schema.json from ontology/model.js. Run: node ontology/write-schema.js
'use strict';
const fs = require('fs');
const path = require('path');
const { SCHEMA } = require('./model');

const FILE = path.resolve(__dirname, '../docs/contract/ontology.v1.schema.json');
fs.writeFileSync(FILE, JSON.stringify(SCHEMA, null, 2) + '\n');
console.log('wrote ' + path.relative(process.cwd(), FILE));
