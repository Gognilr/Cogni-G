'use strict';
const config = require('E:/GitHub/Cogni-G/scripts/electron-builder-fieldtest.cjs');
module.exports = {...config, electronDist:'E:/GitHub/Cogni-G/node_modules/electron/dist', directories:{...config.directories,output:'E:/CogniG-scratch/v69-activation-repack-20261020'}};