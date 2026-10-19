# J14 hard-exit repair evidence (2026-10-19)

J14 preserves all 12 origin and receipt business assertions. It runs the body unconditionally so Electron's custom entry loader cannot skip the checks. It captures the real Electron `app` before installing the logger stub; Electron runs use `app.exit(code)`, while the existing ordinary Node invocation uses `process.exit(code)`. The named negative control is an actual `assert.fail`, not a printed message or manually assigned exit code.

## Final verification

- Ordinary Node J14: exit 0, `TC67-J14/H1 v119 通过：12/12`.
- Ordinary Node named failure child: exit 1 after the same 12 checks, with the named assertion stack.
- Real Electron J14: exit 0, 12/12.
- Real Electron named failure child: exit 1 after 12/12, with the named assertion.
- Electron in-memory rollback control: `Module._compile` rewrites `hardExit(code)` to the former `process.exitCode = code`; the same named failure then leaves the Electron child alive until the parent's bounded timeout (`ETIMEDOUT`). The parent verifies the mutation marker, named failure and soft code before counting this as the regression red control. Parent result: exit 0, 3/3 scenarios.
- Targeted J71 Electron gate: exit 0, 19/19 including E1c.
- `node --check test/v67-j14-import-data-origin.js` and `git diff --check`: exit 0.

The original post-i18n J71 red (`065.log`, exit 1) is preserved byte-for-byte; its archived copy SHA-256 matches the original. Earlier files `j14-green.log`, `j14-negative-child.log` and `j71-green.log` are first-round receipts; the first negative control only printed a marker and is not counted as proof. Final results are in files named `*-final` and `j14-electron-*`.

No build, package change, or product/dist change was made for this repair. Reproducible parent and mutation launchers are included here; the working scratch copies and temporary databases are under `E:\CogniG-scratch\v69-j14-hard-exit-electron-20261019`.

## SHA-256
- electron-evidence-parent.js: 3421E06D734B401202E4888B974607FDCB9EA43C5939A392E7BB6EEC2E70FB74
- electron-soft-exit-mutation-launcher.js: 7AFC26FFB90A291DCB27944970B4742EAD8C9060A0F54658F97176C4C50C346C
- j14-electron-green.log: 8B389590A4CE1F8D9FCDEABFE5B1D5BB888E45C4B6BFBA57DDABB0505DF97D49
- j14-electron-green.result.json: 4240860B443C7AE8262FA2380E6D5EAFA2E28BA635E647EB7664AB270732A4E6
- j14-electron-negative.log: BAEA505A8865AA736C1418B1A989F8846538BCD76406EC1D0738D42175743DEB
- j14-electron-negative.result.json: 8262612E1ED3BC70B2041CEA1D24C9642AB4ACF67DCD91819C630C6EBC585FF2
- j14-electron-parent-summary.exit: 5FECEB66FFC86F38D952786C6D696C79C2DBC239DD4E91B46729D73A27FB57E9
- j14-electron-parent-summary.log: 3F7463F7011E31C466155FE0AF7ACD5976C91E0042E9FD725ED91D9CE1A340FA
- j14-electron-soft-exit-mutation.log: 12A1061380CC2377789C6088AFC45756B7A9F2E975C9F78E1C7F9B8F8E16D18E
- j14-electron-soft-exit-mutation.result.json: DFA2D3F50574C3210BCA5721E40A8C6B6A91C21EB8D28F5534BEC84296B1123F
- j14-green.exit: 5FECEB66FFC86F38D952786C6D696C79C2DBC239DD4E91B46729D73A27FB57E9
- j14-green.log: 565B9D7F2ADF9B8F7C9ACD11DB67975851EF458FA1A311FF1ED261EFF367DC95
- j14-negative-child.exit: 6B86B273FF34FCE19D6B804EFF5A3F5747ADA4EAA22F1D49C01E52DDB7875B4B
- j14-negative-child.log: 8A0ACEA1A260205EB1338829DF07A16C5BBDA4EE244D342951003E83597F254F
- j14-node-green-final.exit: 5FECEB66FFC86F38D952786C6D696C79C2DBC239DD4E91B46729D73A27FB57E9
- j14-node-green-final.log: 68A749BE9AA7F219BEE78E5990144FB3B9E9AB31C7FF5E61499B0411F33E3172
- j14-node-negative-final.exit: 6B86B273FF34FCE19D6B804EFF5A3F5747ADA4EAA22F1D49C01E52DDB7875B4B
- j14-node-negative-final.log: 101CD2A11210377AFCD963AA8D585DA207CBD54C64AFDFA2F28BBE8834D0CCDC
- j71-green-final.exit: 5FECEB66FFC86F38D952786C6D696C79C2DBC239DD4E91B46729D73A27FB57E9
- j71-green-final.log: A964C142FF03F7E64A6A3958DC50EBB1E3BAEB1954147B84177CBA5ED8BEEFE2
- j71-green.exit: 5FECEB66FFC86F38D952786C6D696C79C2DBC239DD4E91B46729D73A27FB57E9
- j71-green.log: E3B29B9CC01AAB19448CFC385A8A50D49C82CB9316853FF5FE1CE58E2D00D95C
- j71-original-red.exit: 6B86B273FF34FCE19D6B804EFF5A3F5747ADA4EAA22F1D49C01E52DDB7875B4B
- j71-original-red.log: C79D7E6800D1413FC2E77AF4ABBEE68C6F479259AD729E9FA9224F25EA80C76E

Final source test SHA-256: 8AE790078718CEFE6CF163D8758415CD11AF708143D7F28B16F8EA1B5A8B75F4
