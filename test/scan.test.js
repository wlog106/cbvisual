// Which files are mapped, how they are classed, and the one-line summaries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLASS, classify, homesOf, scan } from '../src/scan.js';
import { summarise } from '../src/docs.js';
import { analyse } from '../src/analyse.js';
import { matcher, patternsIn } from '../src/patterns.js';
import { isSecretPath, isSecretText, linesWithKeys } from '../src/secrets.js';
import { changesSince } from '../src/git.js';
import { writeSite } from '../src/emit.js';
import { markEntries } from '../src/entries.js';
import { limits } from '../src/parse.js';
import { modelOf, random, rounds, withProject } from './helpers.js';

test('files are put in the right class', () => {
  const cases = {
    'main.go': CLASS.code,
    'pkg/a/a_test.go': CLASS.test,
    'tests/run.sh': CLASS.test,
    'pkg/testing_ground/a.go': CLASS.code,
    'src/latest/index.ts': CLASS.code,
    'src/a.spec.ts': CLASS.test,
    'test_app.py': CLASS.test,
    'vendor/models.py': CLASS.code, // what a shop has to do with vendors
    'vendor/github.com/x/y.go': CLASS.vendor,
    'third-party/a.c': CLASS.vendor,
    'lib/3rdparty/a.c': CLASS.vendor,
    'ios/Pods/X/a.c': CLASS.vendor,
    'deps/graph.py': CLASS.code,
    't/unit/app.py': CLASS.test,
    'lib/t/app.py': CLASS.code,
    'eslint.config.js': CLASS.docs,
    'web/vitest.config.mts': CLASS.docs,
    '.lintstagedrc.js': CLASS.docs,
    'src/app.config.ts': CLASS.code,
    'src/release.ts': CLASS.code,
    'ecosystem.config.js': CLASS.docs,
    'app/config/database.config.ts': CLASS.code,
    'web/playwright.api.config.ts': CLASS.docs,
    'config.js': CLASS.code,
    'src/app/release/release.config.ts': CLASS.code,
    'web/vite.config.build.ts': CLASS.docs,
    'jest.setup.js': CLASS.docs,
    'webpack.dev.js': CLASS.docs,
    'api/v1/api.pb.go': CLASS.generated,
    'external/api.go': CLASS.code,
    'spec/parser_spec.rb': CLASS.test,
    'src/spec/openapi.ts': CLASS.code,
    'app/tests.py': CLASS.test,
    'src/net/tests.rs': CLASS.test,
    'src/main/FooTest.java': CLASS.test,
    'src/main/Contest.java': CLASS.code,
    'base/a_unittest.cc': CLASS.test,
    'lib/a-test.js': CLASS.test,
    'cypress/login.cy.ts': CLASS.test,
    'types/index.d.ts': CLASS.code,
    '.github/scripts/release.js': CLASS.docs,
    'docs/source/conf.py': CLASS.docs,
    'plugins/git/git.plugin.zsh': CLASS.code,
    'web/__tests__/ducks/_generated.ts': CLASS.test,
    'axum-extra/test_files/index.js': CLASS.test,
    'web/tsdown.config.ts': CLASS.docs,
    'docs/examples/array.cpp': CLASS.code, // as long as nothing else is known, see below
    'docs/tests/a.py': CLASS.test,
    'src/docs/render.ts': CLASS.code,
    'single_include/nlohmann/json.hpp': CLASS.generated,
    'tools/amalgamate/amalgamate.py': CLASS.code,
    'src/UnitTests/Bug.cs': CLASS.test,
    'src/IntegrationTests/Fixtures.cs': CLASS.test,
    'ShopTests/Helper.cs': CLASS.test,
    'Shop.Specs/Helper.cs': CLASS.test,
    'src/shop.tests/Helper.cs': CLASS.test,
    'integration-tests/run.py': CLASS.test,
    'src/contests/Contest.cs': CLASS.code,
    // Tests are hidden at first: whole libraries once vanished because of the name of their folder.
    'resources/resource_spec.go': CLASS.code,
    'numpy/testing/utils.py': CLASS.code,
    'src/testing/index.ts': CLASS.code,
    'lib/mock/server.go': CLASS.code,
    'src/e2e/crypto.ts': CLASS.code,
    'e2e/login.ts': CLASS.test,
    'internal/mocks/store.go': CLASS.test,
    'src/vendor/list.ts': CLASS.code,
    'app/vendor/orders.py': CLASS.code,
    'cmd/vendor/github.com/x/y.go': CLASS.vendor,
    'pip/_vendor/rich/box.py': CLASS.vendor,
    'src/thirdparty/hedley.h': CLASS.vendor,
    'com/google/thirdparty/publicsuffix/Type.java': CLASS.code,
  };
  for (const [p, cls] of Object.entries(cases)) assert.equal(classify(p, 'x', true), cls, p);
  assert.equal(classify('web/vendor/jq.js', 'x', true, homesOf(['web/package.json'])), CLASS.vendor, 'beside a package.json');
  assert.equal(classify('packages/a/i18next.config.ts', 'x', true, homesOf(['packages/a/package.json'])), CLASS.docs);
  const own = homesOf(['src/app/vendor/onboarding/license-upload.tsx', 'lib/vendor/fast/LICENSE-MIT.txt']);
  assert.equal(classify('src/app/vendor/list.tsx', 'x', true, own), CLASS.code, 'code about licences is no licence');
  assert.equal(classify('lib/vendor/fast/a.c', 'x', true, own), CLASS.vendor);
  const redis = homesOf(['src/server.c', 'deps/lua/COPYRIGHT', 'deps/Makefile', 'x/vendor/autoload.php', 'src/external/api.go']);
  for (const p of ['deps/lua/src/a.c', 'deps/linenoise/b.c', 'x/vendor/y/z.php'])
    assert.equal(classify(p, 'x', true, redis), CLASS.vendor, p);
  for (const p of ['src/server.c', 'src/external/api.go']) assert.equal(classify(p, 'x', true, redis), CLASS.code, p);
  assert.equal(classify('config.yaml', 'a: 1', false), CLASS.docs);
  assert.equal(classify('ent/client.go', '// Code generated by ent, DO NOT EDIT.\npackage ent', true), CLASS.generated);
  assert.equal(classify('gen.go', 'package main\n\n// This tool writes code.\n', true), CLASS.code);
  assert.equal(
    classify('x_pb.py', '# -*- coding: utf-8 -*-\n# Generated by the protocol buffer compiler.  DO NOT EDIT!\n', true),
    CLASS.generated,
  );
  assert.equal(classify('a.js', '/* eslint-disable */\n/**\n * @generated\n */\nfoo()', true), CLASS.generated);
  const cls = (name, src, isCode = true) => classify(name, src, isCode);
  assert.equal(cls('P.java', '// Generated from P.g4 by ANTLR 4.9.2\nclass P {}'), CLASS.generated);
  assert.equal(cls('p.c', '/* A Bison parser, made by GNU Bison 3.8.2.  */\n'), CLASS.generated);
  assert.equal(cls('a.rs', '// This file was automatically generated by x.\n'), CLASS.generated);
  assert.equal(cls('a.ts', '// Do not edit the list below without asking.\n'), CLASS.code);
  assert.equal(cls('a.go', '// Package cover reads the profiles\n// generated by "go test".\npackage a\n'), CLASS.code);
  assert.equal(cls('a.go', '// Generated by x.\npackage a\n'), CLASS.generated);
  assert.equal(cls('CHANGES.md', '- `api.go` is generated, do not edit it\n', false), CLASS.docs);
  assert.equal(
    classify('a.go', 'package a\n\nconst mark = `\n// Code generated by x. DO NOT EDIT.\n`\n', true),
    CLASS.code,
    'only talks about it',
  );
});

test('the first line of a script says what it is, capitals do not matter, a header may be C++', () =>
  withProject(
    {
      'bin/bats': '#!/usr/bin/env bash\nrun() { :; }\nrun\n',
      'bin/serve': '#!/usr/bin/env -S PYTHONUTF8=1 python3.12 -u\ndef serve(): pass\nserve()\n',
      'bin/tool': '#!/usr/local/bin/node\nfunction go() {}\ngo();\n',
      'bin/perl-thing': '#!/usr/bin/perl\nprint 1;\n',
      'bin/notes': 'just words\n',
      'UP.CPP': 'int up() { return 1; }\n',
      'include/log.h': '#pragma once\nnamespace log { class Sink; }\n',
      'include/list.h': '/* class X { */\nstruct list { int class_id; };\n',
    },
    async (dir) => {
      const { table, skipped } = await analyse(dir);
      assert.deepEqual(Object.fromEntries(table.files.map((f) => [f.path, f.lang])), {
        'UP.CPP': 'cpp',
        'bin/bats': 'bash',
        'bin/serve': 'python',
        'bin/tool': 'javascript',
        'include/list.h': 'c',
        'include/log.h': 'cpp',
      });
      assert.equal(table.byPath.get('bin/bats').refs.length, 1);
      assert.deepEqual(skipped.map((s) => s[0]).sort(), ['bin/notes', 'bin/perl-thing']);
    },
  ));

test('folders passed over outside git are named', () =>
  withProject({ 'a.py': 'x = 1\n', 'dist/a.py': 'x = 1\n', 'src/target/mod.rs': 'fn f() {}\n' }, async (dir) => {
    const { skipped } = await analyse(dir);
    assert.deepEqual(skipped.map((s) => s[0]).sort(), ['dist/', 'src/target/']);
  }));

test('odd files do not stop the scan', () =>
  withProject(
    {
      'empty.go': '',
      'only-newlines.py': '\n\n\n',
      'crlf.go': 'package a\r\n\r\nfunc A() {}\r\n',
      'bom.go': '\uFEFFpackage a\n\nfunc B() { A() }\n',
      'binary.c': 'int a\0b;',
      'broken.go': 'package a\n\nfunc (((( {\n',
      'broken.py': 'def (:\n  class\n',
      'broken.ts': 'export { from "x',
      'emoji 檔案.py': 'def f():\n    return "😀"\n\nf()\n',
      'package-lock.json': '{}',
    },
    async (dir) => {
      const { table, skipped } = await analyse(dir);
      const paths = table.files.map((f) => f.path);
      assert.deepEqual(paths, ['bom.go', 'broken.go', 'broken.py', 'broken.ts', 'crlf.go', 'emoji 檔案.py']);
      assert.deepEqual(skipped.map((s) => s[0]).sort(), ['binary.c', 'empty.go', 'only-newlines.py', 'package-lock.json']);
      const a = table.syms.find((s) => s.name === 'A');
      assert.deepEqual([a.line, a.col], [2, 5]);
      assert.equal(table.byPath.get('bom.go').refs.length, 1);
      assert.equal(table.byPath.get('emoji 檔案.py').refs.length, 1);
    },
  ));

test('summaries are what the author wrote about the thing, and nothing else', () => {
  const about = (name, src, lang = null) => summarise({ path: name, src, lang });
  const colon = 'Stores may use each other. Mind the following:';
  assert.equal(about('a.md', `# Stores\n\n${colon}\n\n- this is the first thing to know\n`), 'Stores may use each other.');
  assert.equal(
    about('c.md', '[logo]: https://x/y?token=1\n[ci]: https://x\n\nA framework for programs on servers.\n'),
    'A framework for programs on servers.',
  );
  assert.equal(
    about('d.md', 'https://x.org/a/picture.png\n\nMore tools for the library [`axum`].\n'),
    'More tools for the library axum.',
  );
  assert.equal(
    about('e.md', '::: warning\nThis is switched off for now.\n:::\n\nRepairs what is broken in files.\n'),
    'Repairs what is broken in files.',
  );
  assert.equal(about('b.md', '::: tip\nRead this page before the others.\n:::\n'), 'Read this page before the others.');
  assert.equal(about('env.d.ts', '/// <reference types="vite/client" />\ndeclare const a: string;\n', 'typescript'), '');
  const readme = [
    '<p align="center"><img src="x.png"></p>',
    '# nanoMODBUS',
    '[![CI](https://x/badge.svg)](https://x)',
    'If you found this library useful, buy me a coffee on [ko-fi](https://x)',
    '## About\nnanoMODBUS is a small C library. It is fast.',
  ].join('\n\n');
  assert.equal(about('README.md', readme), 'nanoMODBUS is a small C library.');
  assert.equal(about('README.md', '# T\n\n```sh\nnpm install something long\n```\n\n- a list item that is long enough\n'), '');
  assert.equal(about('a.h', '/** @file */\n\n/** Does things with files. */\nint a;', 'c'), 'Does things with files.');
  assert.equal(
    about('a.c', '/*\n * Copyright (c) 2020 Someone\n * Permission is granted\n */\n\n// Ring buffer for the UART.\nint a;', 'c'),
    'Ring buffer for the UART.',
  );
  assert.equal(
    about('a.go', '//go:build linux\n\n// Package a reads files.\n// More.\npackage a', 'go'),
    'Package a reads files.',
  );
  assert.equal(about('a.c', '/* $OpenBSD$ */\n\n/*\n * Copyright (c) 2007 A\n */\n\nint x;\n', 'c'), '');
  assert.equal(
    about('a.c', '/* $Id: a.c,v 1.2 2001/01/01 x Exp $\n * Draws the window. */\n\nint x;\n', 'c'),
    'Draws the window.',
  );
  assert.equal(about('lib.rs', '//! Extra for [`shop`] and [carts](a::b).\n\nfn a() {}\n', 'rust'), 'Extra for shop and carts.');
  assert.equal(
    about('README.md', '# A\n\nThere are two components:\n\n- one\n\nIt is like [Fish][1] in a bowl.\n', null),
    'It is like Fish in a bowl.',
  );
  const shown =
    '<p><a href="x"><img src="y"></a></p>\n<h3>Every site on time</h3>\n<p align="center">Clocks is a [set] of clocks.</p>\n<p>\n<b>By</b></p>\n';
  assert.equal(about('README.md', shown, null), 'Clocks is a set of clocks.');
  for (const mark of ['$RCSfile: a.c,v $', 'From: $NetBSD: a.c 3 $', 'Last modified: $Date$ by $Author$', '$Rev: 12 $'])
    assert.equal(about('a.c', `/* ${mark} */\n\nint x;\n`, 'c'), '', mark);
  assert.equal(about('a.py', '"""$Id$\n\nCounts sheep."""\n', 'python'), 'Counts sheep.');
  const tongues =
    '<p><a href="a">Deutsch</a> <a href="b">中文</a> <a href="c">Русский</a> <a href="d">العربية</a></p>\n\nKeeps photos safe at home.\n';
  assert.equal(about('README.md', tongues, null), 'Keeps photos safe at home.');
  const headed = '"""\nshop.cart\n~~~~~~~~~\n\nKeeps what was chosen.\n"""\n';
  assert.equal(about('cart.py', headed, 'python'), 'Keeps what was chosen.');
  assert.equal(about('cart.py', '"""\n=======\nA shop\n=======\n"""\n', 'python'), 'A shop');
  assert.equal(about('a.go', '// Code generated by x. DO NOT EDIT.\npackage a', 'go'), '');
  assert.equal(about('a.py', '#!/usr/bin/env python\n"""Runs the job.\n\nDetails."""\n', 'python'), 'Runs the job.');
  assert.equal(about('a.js', '// eslint-disable-next-line\nfoo()', 'javascript'), '');
  assert.equal(about('run.sh', '#!/bin/bash\n# Deploys the site.\nset -e', 'bash'), 'Deploys the site.');
  // Nothing that only looks like a description.
  const long = 'x = 1;\n'.repeat(400);
  assert.equal(
    about('a.c', '/* Uses abbreviations, e.g. this one, in the U.S. now. Second. */\nint a;', 'c'),
    'Uses abbreviations, e.g. this one, in the U.S. now.',
  );
  assert.equal(about('a.js', `/** Adds two numbers. */\nexport function add(a, b) {}\n${long}`, 'javascript'), '');
  assert.equal(about('a.js', `/** Sums of all kinds. */\n\nimport x from 'y';\n${long}`, 'javascript'), 'Sums of all kinds.');
  assert.equal(about('a.c', '/* Includes ------------------*/\n#include "a.h"\n/* USER CODE BEGIN Includes */', 'c'), '');
  assert.equal(about('a.yaml', '# yaml-language-server: $schema=x.json\na: 1'), '');
  assert.equal(about('a.py', '"""\nCopyright 2020 Someone. All rights reserved.\n"""\n', 'python'), '');
  assert.equal(about('a.ts', "// import a from 'a';\n// const b = a();\nfoo();", 'typescript'), '');
  assert.equal(about('a.js', '// Pragmatic encoding: utf-8.\nfoo();', 'javascript'), 'Pragmatic encoding: utf-8.');
  assert.equal(
    about('README.md', 'My project\n==========\n\nReads files and writes others.\n'),
    'Reads files and writes others.',
  );
  assert.equal(
    about('A.java', '/* Copyright X */\npackage a;\n\n/** Reads files. */\n@Deprecated\npublic final class A {}', 'java'),
    'Reads files.',
  );
  assert.ok(about('README.md', `# T\n\n${'very long words '.repeat(60)}`).length <= 220);
});

test('one impossible file does not cost the map', () =>
  withProject(
    {
      'a/deep.go': `package a\n\nvar x = ${'f('.repeat(20000)}1${')'.repeat(20000)}\n`,
      'a/chain.go': `package a\n\nfunc C() { x${'.f()'.repeat(20000)} }\n`,
      'a/ok.go': 'package a\n\nfunc A() { B() }\nfunc B() {}\n',
      'deep.js': `const x = ${'['.repeat(20000)}${']'.repeat(20000)};\nfoo${'.f()'.repeat(20000)};\n`,
      'ok.js': 'function a() {}\na();\n',
    },
    async (dir) => {
      const { table, skipped } = await analyse(dir);
      assert.equal(table.byPath.get('a/ok.go').refs.length, 1);
      assert.equal(table.byPath.get('ok.js').refs.length, 1);
      assert.ok(skipped.length >= 2);
    },
  ));

test('a folder that git ignores, a repository inside, a file that cannot be read', () =>
  withProject({ '.gitignore': 'build/\n', 'a.js': 'a();\n', 'build/b.js': 'b();\n', 'sub/c.js': 'c();\n' }, async (dir) => {
    const git = (at, ...args) =>
      execFileSync('git', ['-C', path.join(dir, at), '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        stdio: 'pipe',
      });
    git('sub', 'init', '-q');
    git('sub', 'add', '-A');
    git('sub', 'commit', '-qm', 'one');
    git('', 'init', '-q');
    git('', 'add', '.gitignore', 'a.js');
    fs.symlinkSync('/nowhere/at/all.js', path.join(dir, 'broken.js'));
    const paths = async (at) => (await analyse(path.join(dir, at))).table.files.map((f) => f.path);
    assert.deepEqual(await paths(''), ['a.js']);
    const left = (await analyse(dir)).skipped.find(([p]) => p.startsWith('sub'));
    assert.deepEqual(left, ['sub/', 'a repository of its own']);
    assert.deepEqual(await paths('build'), ['b.js']);
  }));

test('a map holds what git tracks, and nothing that looks like a password', () =>
  withProject(
    {
      '.gitignore': '*.log\n',
      'a.js': 'a();\n',
      '.env': 'TOKEN=SECRET-1\n',
      'conf/prod.env': 'TOKEN=SECRET-2\n',
      'conf/secrets.yaml': 'token: SECRET-3\n',
      'conf/tls.yaml':
        'key: |\n  -----BEGIN ' +
        'RSA PRIVATE KEY-----\n  SECRET-4\n  MIIEpAIBAAKCAQEA04up8hoqzS1abcdefgh0123456789xyzABCDEFGHIJKLMNOP\n',
      '.ssh/notes.txt': 'SECRET-5\n',
      'esp/secrets.h': '#define WIFI "SECRET-6"\n',
      'infra/main.tfvars.json': '{"a": "SECRET-7"}\n',
      '.env.example': 'TOKEN=put yours here\n',
      'conf/env.md': 'where to put your TOKEN\n',
      'docs/secrets.md': 'how we keep secrets\n',
      'sub/key.test.js': "const pem = '-----BEGIN PRIVATE KEY-----';\n",
    },
    async (dir) => {
      const git = (...args) =>
        execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
      const look = async (options) => {
        const { table, skipped } = await analyse(dir, options);
        assert.doesNotMatch(JSON.stringify(table.files.map((f) => f.src)), /SECRET-/);
        return { paths: table.files.map((f) => f.path), why: Object.fromEntries(skipped) };
      };
      const fine = ['a.js', 'conf/env.md', 'docs/secrets.md', 'sub/key.test.js'];
      fs.writeFileSync(path.join(dir, 'x.log'), 'x');
      assert.deepEqual((await look()).paths, fine, 'without git');
      git('init', '-q');
      assert.deepEqual((await look()).paths, [], 'a checkout of nothing');
      git('add', '-f', '.');
      git('commit', '-qm', 'all of it');
      const { paths, why } = await look();
      assert.deepEqual(paths, fine, 'tracked');
      assert.equal(why['.env'], 'may hold passwords or keys');
      assert.equal(why['conf/tls.yaml'], 'holds a password or a private key');
      fs.writeFileSync(path.join(dir, 'mine.txt'), 'remember the milk\n');
      fs.writeFileSync(path.join(dir, 'id_rsa.pem'), 'SECRET-8\n');
      const now = await look();
      assert.deepEqual([now.paths, now.why['mine.txt'], now.why['id_rsa.pem']], [fine, 'not tracked by git', why['.env']]);
      assert.deepEqual((await look({ untracked: true })).paths, [...fine, 'mine.txt'].sort());
    },
  ));

test('what is named like a secret, and what only sounds like one', () => {
  const secret =
    '.env .env.production .env.dist.local .env.defaults.local .envrc prod.env secrets.prod.yaml secrets-prod.yaml db/credentials.json ' +
    'secrets-prod-eu.yaml secrets.us-east-1.yaml secrets.prod.eu.yaml credentials-2024-01.json clientSecret.json token.txt default.env ' +
    'secrets.production.json passwords.txt vault-password.txt kubeconfig.yaml .kube/prod.yaml .azure/accessTokens.json ' +
    'application_default_credentials.json conf/tls.key id_ed25519 deploy/id_rsa prod.tfvars a/.aws/credentials .npmrc';
  const open =
    '.env.example .env.dist sample.env secrets.example.yaml templates/secret.yaml .github/workflows/secrets.yml src/env.d.ts ' +
    'i18n/en/credentials.json db/migrations/012_add_credentials.sql Tables/Secret.sql include/grpc/credentials.h .env.d.ts ' +
    '.azure/pipelines/ci.yml design/tokens.json src/secrets.js src/password.go docs/secrets.md security.get_service_credentials.md model/Credentials.h';
  for (const p of secret.split(' ')) assert.equal(isSecretPath(p), true, p);
  for (const p of open.split(' ')) assert.equal(isSecretPath(p), false, p);
  const line = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gt';
  const holds = (src, file = 'a.txt', isProgram = false) => isSecretText(file, src, isProgram);
  assert.ok(holds(`-----BEGIN OPENSSH PRIVATE KEY-----\n${line}\n`));
  assert.ok(holds(`-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,1234\n\n${line}\n`));
  assert.ok(holds('---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----\nx'));
  assert.ok(holds('PuTTY-User-Key-File-3: ssh-ed25519\n'));
  assert.ok(holds(`AGE-SECRET-KEY-1${'Q'.repeat(58)}`));
  const wrapped = Buffer.from(`-----BEGIN RSA PRIVATE KEY-----\n${line}\n${line}\n`).toString('base64');
  assert.ok(holds(`data:\n  tls.key: ${wrapped}\n`, 'cluster.yaml'));
  assert.ok(!holds(`const key = '-----BEGIN PRIVATE KEY-----\n${line}';`, 'test/ssl_test.rb'));
  assert.ok(!holds('// the key "foo" is\n', 'src/credentials.h', true));
  assert.equal(isSecretPath(`secrets${'_a'.repeat(5000)}.x`), false);
  assert.ok(!holds('The file has to begin with `-----BEGIN PRIVATE KEY-----`, else it is refused.\n'));
  assert.ok(holds('const char* password = "hunter2";', 'esp/secrets.h', true));
  assert.ok(holds('#define WIFI "hunter2"', 'esp/arduino_secrets.h', true));
  assert.ok(!holds('#include "grpc/grpc.h"\nclass ChannelCredentials;', 'include/credentials.h', true));
  const start = performance.now();
  holds('pass'.repeat(400_000), 'secrets.h', true);
  assert.ok(performance.now() - start < 2000, 'a hostile file is read quickly');
});

test('the folder that was asked for decides, whatever git has been told by those who started us', () =>
  withProject({ 'mine/a.py': 'a = 1\n', 'mine/note.py': 'n = 1\n', 'other/note.py': '', 'other/a.py': '' }, async (dir) => {
    const at = (name) => path.join(dir, name);
    const git = (name, ...args) => execFileSync('git', ['-C', at(name), ...args], { stdio: 'pipe' });
    for (const name of ['mine', 'other']) git(name, 'init', '-q');
    git('mine', 'add', 'a.py');
    git('other', 'add', '-A');
    const vars = { GIT_DIR: at('other/.git'), GIT_INDEX_FILE: at('other/.git/index'), GIT_WORK_TREE: at('other') };
    for (const [name, value] of Object.entries(vars)) {
      process.env[name] = value;
      try {
        const { table } = await analyse(at('mine'));
        assert.deepEqual([name, ...table.files.map((f) => f.path)], [name, 'a.py']);
      } finally {
        delete process.env[name];
      }
    }
  }));

test('a .gitignore outside a checkout counts, whatever the files are called, or else nothing is written', () =>
  withProject({ '.gitignore': 'mine.py\n', 'mine.py': 'm = 1\n', 'a.py': 'a = 1\n', ':!a.py': 'b = 1\n' }, async (dir) => {
    const paths = async (options) => (await analyse(dir, options)).table.files.map((f) => f.path);
    assert.deepEqual(await paths(), [':!a.py', 'a.py']);
    process.env.GIT_LITERAL_PATHSPECS = '1';
    try {
      assert.deepEqual(await paths(), [':!a.py', 'a.py']);
    } finally {
      delete process.env.GIT_LITERAL_PATHSPECS;
    }
    const { PATH } = process.env;
    process.env.PATH = '/nowhere';
    try {
      await assert.rejects(paths(), /has a \.gitignore, and git/);
      assert.equal((await paths({ untracked: true })).length, 3);
    } finally {
      process.env.PATH = PATH;
    }
    fs.writeFileSync(path.join(dir, '.gitignore'), 'nothing-here\n');
    assert.equal((await paths()).length, 3, 'a list that names none of the files');
  }));

test('a tracked folder that became a link does not lead out of the repository, and a map is not mapped', () =>
  withProject({ 'repo/d/e/o.py': 'o = 1\n', 'repo/a.py': 'a = 1\n', 'away/e/o.py': 'private = 1\n' }, async (dir) => {
    const root = path.join(dir, 'repo');
    const git = (...args) =>
      execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'one');
    fs.rmSync(path.join(root, 'd'), { recursive: true });
    fs.symlinkSync(path.join(dir, 'away'), path.join(root, 'd'));
    for (const options of [{}, { untracked: true }]) {
      const { table, skipped } = await analyse(root, options);
      assert.deepEqual(
        table.files.map((f) => f.path),
        ['a.py'],
      );
      assert.ok(skipped.some(([p, why]) => p === 'd/e/o.py' && /link/.test(why)));
    }
    assert.ok(!changesSince(root, 'HEAD', ['a.py', 'd/e/o.py']).files.has('d/e/o.py'));
    const model = await modelOf(root);
    writeSite(model, path.join(root, 'site'));
    const { table } = await analyse(root, { untracked: true });
    assert.deepEqual(
      table.files.map((f) => f.path).filter((p) => /data\.json|index\.html/.test(p)),
      [],
    );
  }));

test('a repository in a plain folder, and one that git cannot read', () =>
  withProject(
    {
      '.gitignore': 'out/\n',
      'out/x.js': 'x();\n',
      'b.js': 'b();\n',
      'one/a.js': 'a();\n',
      'bad/.git': 'gitdir: /nowhere\n',
      'bad/c.js': 'c();\n',
    },
    async (dir) => {
      execFileSync('git', ['-C', path.join(dir, 'one'), 'init', '-q']);
      execFileSync('git', ['-C', path.join(dir, 'one'), 'add', 'a.js']);
      fs.writeFileSync(path.join(dir, 'one', 'mine.js'), 'mine();\n');
      const { table, skipped } = await analyse(dir);
      assert.deepEqual(
        table.files.map((f) => f.path),
        ['b.js', 'one/a.js'],
      );
      const why = Object.fromEntries(skipped);
      assert.deepEqual([why['bad/'], why['one/mine.js']], ['a repository that git cannot read', 'not tracked by git']);
      await assert.rejects(analyse(path.join(dir, 'bad')), /git does not say/);
      assert.equal((await analyse(path.join(dir, 'bad'), { untracked: true })).table.files.length, 1);
    },
  ));

test('a licence is no summary, but a program about licences may have one', () => {
  const about = (name, src, lang = null) => summarise({ path: name, src, lang });
  assert.equal(about('a.py', '"""Parse licenses of packages."""\n', 'python'), 'Parse licenses of packages.');
  assert.equal(about('a.c', '/* Released under the MIT license. */\nint a;', 'c'), '');
  assert.equal(about('a.py', '"""Copyright (c) 2020 X.\n\nReads files."""\n', 'python'), 'Reads files.');
  assert.equal(
    about('A.java', '/** Turns a {@link Foo#bar} into <b>{@code int}</b>&nbsp;x. */\nclass A {}', 'java'),
    'Turns a Foo.bar into int x.',
  );
  assert.equal(
    about('i.md', 'LevelDB\n=====\n\n_Jeff Dean, Sanjay Ghemawat_\n\nA library that stores keys and values.\n'),
    'A library that stores keys and values.',
  );
  assert.equal(about('C.toml', '# THIS FILE IS AUTOMATICALLY GENERATED BY CARGO\n[package]'), '');
  assert.equal(
    about('j.hpp', '//  __|  |   __|  |  JSON for C++\n// |  |  |__   |  |  by hand\n#pragma once', 'cpp'),
    'JSON for C++ by hand',
  );
  assert.equal(
    about('n.js', '// Based on x with modifications: 1. Smaller. 2. Faster\n\nfoo();', 'javascript'),
    'Based on x with modifications: 1. Smaller.',
  );
  // In Rust /// is about the next item, unless that is what the file is for.
  assert.equal(about('fnv.rs', '/// A map with another hasher.\npub type HashMap = X;\n', 'rust'), '');
  assert.equal(about('fnv.rs', '//! Hashing.\n\n/// A map.\npub type HashMap = X;\n', 'rust'), 'Hashing.');
  assert.equal(
    about('parse_quote.rs', '/// Quotes and parses.\n#[macro_export]\nmacro_rules! parse_quote {}\n', 'rust'),
    'Quotes and parses.',
  );
});

test('where programs start', async () => {
  const entries = (files) =>
    withProject(files, async (dir) => {
      const { table } = await analyse(dir);
      markEntries(table.files);
      return table.files.filter((f) => f.entry).map((f) => f.path);
    });
  const x = 'x = 1\n';
  assert.deepEqual(
    await entries({
      'pyproject.toml': '[project.scripts]\na = "pkg.a:main"\n\n[tool.poetry.scripts]\nb = "pkg.b:main"\n',
      'setup.py': 'setup(entry_points={"console_scripts": ["c = pkg.c:main", "d=pkg.d:main"]}, name="y")\n',
      'pkg/a.py': x,
      'pkg/b.py': x,
      'pkg/c.py': x,
      'pkg/d.py': x,
      'pkg/e.py': '"""Run it:\n\nif __name__ == "__main__":\n    main()\n"""\n',
      'pkg/f.py': 'if __name__ == "__main__":\n    x = 1\n',
    }),
    ['pkg/a.py', 'pkg/b.py', 'pkg/c.py', 'pkg/d.py', 'pkg/f.py'],
  );
  assert.deepEqual(
    await entries({
      'package.json': '{"exports": {".": {"import": "./lib/a.js"}, "./b": "./lib/b.js"}}',
      'lib/a.js': 'a();\n',
      'lib/b.js': 'b();\n',
    }),
    ['lib/a.js'],
  );
  assert.deepEqual(
    await entries({
      'package.json':
        '{"main": "lib.js", "scripts": {"start": "node --run start-server", "start-server": "NODE_ENV=x node --import=tsx server/main.js", "lint": "node tools/lint.js", "dev": "vite"}}',
      'lib.js': 'a();\n',
      'server/main.js': 'b();\n',
      'tools/lint.js': 'c();\n',
    }),
    ['lib.js', 'server/main.js'],
    'what the scripts run, when they are about starting',
  );
  const started = (start) =>
    entries({
      'package.json': JSON.stringify({ scripts: { start } }),
      ...Object.fromEntries(['hook.js', 'server.js', 'scripts/dev.js', 'src/a.ts'].map((f) => [f, 'a();\n'])),
    });
  assert.deepEqual(await started('node -r ./hook.js --inspect server.js'), ['server.js'], 'not the value of an option');
  assert.deepEqual(await started('tsc && nodemon -w hook.js --exec "ts-node src/a.ts"'), ['src/a.ts']);
  assert.deepEqual(await started('node scripts/dev.js'), [], 'what builds it');
  assert.deepEqual(await entries({ 'src/form.rs': '#![allow(deprecated)]\nfn f() {}\n' }), [], 'no #! line');
});

test('a README: the quotation at its top says what the project is, and a note about the README nothing', () => {
  const about = (src) => summarise({ path: 'README.md', src, lang: null });
  assert.equal(about('# ky\n\n> Ky is a tiny HTTP client\n\nIt targets browsers and others.\n'), 'Ky is a tiny HTTP client');
  for (const note of ['> [!NOTE]\n> This is for the next version of it.', '> **Note:** This holds the core of it only.'])
    assert.equal(about(`# a\n\n${note}\n\nA framework with elegant syntax.\n`), 'A framework with elegant syntax.');
  assert.equal(
    about('This document serves as a guide to it.\n\n## What is it?\n\nIt is a fast cache for everybody.\n'),
    'It is a fast cache for everybody.',
  );
  assert.equal(
    about('Please send bug reports to David M. Gay.\n\nIt is a fast cache for everybody.\n'),
    'It is a fast cache for everybody.',
  );
  for (const good of ['A bot that posts comments to pull requests.', 'This page builder lets you build pages.'])
    assert.equal(about(`# a\n\n${good}\n\nRun the installer that we have.\n`), good);
  for (const other of [
    'This project is no longer maintained.',
    'Looking for the docs of version 1?',
    '"It is simple" - Leonardo',
    'Status: beta, and so on',
  ])
    assert.equal(about(`# a\n\n> ${other}\n\nA small framework for the web.\n`), 'A small framework for the web.');
  assert.equal(about('# a\n\n> It sells what there is\n>\n> And more than that\n'), 'It sells what there is');
});

test('input that once took minutes, or for ever', async () => {
  const many = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\n');
  const all = (n, name) => many(n, name).replaceAll('\n', ', ');
  const files = {
    'macros/self.c': `#define A ${'A+'.repeat(60)}A\n#if A\nint x;\n#endif\n`,
    'macros/ring.c': `${many(8, (i) => `#define M${i} (${all(4, (j) => `M${(i + j + 1) % 8}`).replaceAll(',', '+')})`)}\n#if M0\nint x;\n#endif\n`,
    'macros/again.c': many(3000, () => '#define X 1\nint a = X;'),
    'A.java': many(40, (i) => `interface C${i} extends ${all(40, (j) => `C${j}`)} { default void m${i}() { this.q(); } }`),
    'a.py': many(30, (i) => `class C${i}(${all(30, (j) => `C${j}`)}):\n  def m(self): self.zz()`),
    'a.cpp': many(40, (i) => `class C${i} : ${all(40, (j) => `public C${j}`)} { void m${i}() { this->q(); } };`),
    'box/Cargo.toml': `[package]\n${'\n'.repeat(150_000)}`,
    'package.json': `{"scripts": {"start": "${'-node '.repeat(30_000)}"}}`,
    'words.c': many(3000, () => `ABCD ${'abc '.repeat(100)}`),
  };
  for (let i = 0; i < 80; i++) files[`js/m${i}.js`] = `${many(80, (j) => `export * from './m${j}.js';`)}\nfoo();\n`;
  for (let i = 0; i < 1500; i++) files[`inc/h${i}.h`] = `#include "h${i + 1}.h"\nint v${i};\n`;
  const { patience } = limits;
  limits.patience = 1500; // of real time: other tests run at the same moment
  try {
    await withProject(files, async (dir) => {
      const started = Date.now();
      const { skipped } = await analyse(dir);
      assert.ok(Date.now() - started < 15_000, `${Date.now() - started} ms`);
      const partly = skipped.filter(([, why]) => /takes too long/.test(why)).map(([f]) => f);
      assert.ok(partly.includes('words.c'), 'the reason is given');
      assert.ok(!skipped.some(([f]) => f.startsWith('inc/')), 'a long chain of headers is no reason to give up');
    });
  } finally {
    limits.patience = patience;
  }
});

test('a checkout that is reached through a link, or that says its files are elsewhere, is no plain folder', () =>
  withProject({ 'repo/sub/a.py': 'a = 1\n', 'repo/sub/mine.py': 'm = 1\n' }, async (dir) => {
    const repo = path.join(dir, 'repo');
    const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
    git('init', '-q');
    git('add', 'sub/a.py');
    fs.symlinkSync(path.join(repo, 'sub'), path.join(dir, 'link'));
    const paths = async (at) => (await analyse(path.join(dir, at))).table.files.map((f) => f.path);
    assert.deepEqual(await paths('link'), ['a.py']);
    git('config', 'core.worktree', os.tmpdir() === '/usr' ? '/' : '/usr');
    await assert.rejects(paths('repo/sub'), /git does not say/);
    git('config', '--unset', 'core.worktree');
    fs.writeFileSync(path.join(repo, '.git/index'), 'broken');
    await assert.rejects(paths('repo/sub'), /git does not say/);
    await assert.rejects(paths('link'), /git does not say/);
  }));

test('no file is read for minutes, whatever is repeated in it', async () => {
  const pieces = [
    '\n',
    ' ',
    '/* ',
    '// ',
    'class a ',
    'class a\n',
    'namespace ',
    'template <',
    '#if a\n',
    '#define A(a) \\\n',
    '"',
    "'",
    '`',
    '<!--',
    '<a',
    '[a]\n\n',
    '/// <summary>a</summary>\n[a]\n\n',
    '<Using ',
    '<PropertyGroup>',
  ];
  const slow = [];
  await Promise.all(
    pieces.map((piece) => {
      const src = `x\n${piece.repeat(Math.ceil(120_000 / piece.length))}\nx`;
      const files = Object.fromEntries(
        ['a.h', 'b.cpp', 'c.py', 'd.js', 'e.md', 'f.go', 'g.sh', 'h.cs', 'i.java', 'j.csproj'].map((name) => [name, src]),
      );
      return withProject(files, (dir) => {
        const start = performance.now();
        for (const f of scan(dir, {}).files) summarise(f);
        const ms = performance.now() - start;
        if (ms > 1500) slow.push([piece, Math.round(ms)]);
      });
    }),
  );
  assert.deepEqual(slow, []);
});

test('patterns, made up at random, mean what git takes them for', () =>
  withProject({}, (dir) => {
    execFileSync('git', ['-C', dir, 'init', '-q']);
    const next = random(7);
    const pick = (list) => list[Math.floor(next() * list.length)];
    // `a**` is the same as `a*`, says git's manual. Git itself takes it for more when a letter stands before it.
    const word = () =>
      Array.from({ length: 1 + Math.floor(next() * 3) }, () =>
        pick(['a', 'b', 'c', '*', '?', '[ab]', '[!a]', '.a', '[[:alpha:]]', '[^[:digit:]c]', '[]a]']),
      )
        .join('')
        .replace(/\*{2,}/g, '*');
    const folders = ['', 'a/', 'b/', 'ab/', 'a/b/', 'a/b/c/', 'c.a/a/'];
    const files = folders.flatMap((d) =>
      ['a', 'b', 'abc', 'c.a', 'bb'].map((f) => `${d}x/${f}`.replace('x/', next() < 0.5 ? '' : 'a.a/')),
    );
    const paths = [...new Set(files)];
    const lines = [];
    for (let i = 0; i < rounds(200); i++) {
      const words = Array.from({ length: 1 + Math.floor(next() * 3) }, () => (next() < 0.25 ? '**' : word()));
      const pattern = `${next() < 0.2 ? '/' : ''}${words.join('/')}${next() < 0.2 ? '/' : ''}`;
      lines.push(`${next() < 0.3 ? '!' : ''}${pattern}`);
      const list = lines.slice(next() < 0.5 ? -1 : -4);
      fs.writeFileSync(path.join(dir, '.gitignore'), `${list.join('\n')}\n`);
      const asked = spawnSync('git', ['-C', dir, 'check-ignore', '--no-index', '--stdin'], {
        input: paths.join('\n'),
        encoding: 'utf8',
      });
      assert.deepEqual(paths.filter(matcher(list)), asked.stdout.split('\n').filter(Boolean), list.join(' '));
    }
  }));

test('patterns mean what they do in .gitignore', () => {
  const cases = [
    ['*.js', 'a.js x/y/b.js', 'a.jsx js'],
    ['build', 'build build/a x/build/b/c', 'builds a/rebuild'],
    ['build/', 'build/a x/build/b', 'build x/build'],
    ['/src', 'src/a src', 'x/src/a'],
    ['src/api', 'src/api/x', 'y/src/api/x'],
    ['src/*.go', 'src/a.go', 'src/x/a.go'],
    ['src/**/*.go', 'src/a.go src/x/y/a.go', 'a.go'],
    ['**/gen', 'gen/a x/gen/a', 'xgen/a'],
    ['a/**', 'a/b a/b/c', 'a b/a'],
    ['a/**\n!b', 'a/c a/b/c', 'a/b b'], // b is back, and what is in it still in a
    ['.', 'a a/b', ''],
    ['[!]a]', 'b', '] a'],
    ['[a\\]]x', 'ax ]x', 'bx'],
    ['v[0-9a].?', 'v1.x va.y', 'vb.x v1.xy v1.'],
    ['v[!0-9]', 'vx', 'v1'],
    ['a\\*b', 'a*b', 'axb'],
    ['*.md\n!README.md', 'x.md', 'README.md x/README.md'],
    ['# *\n\n  \n', '', 'a'],
    ['a[b', '', 'a[b ab'],
    ['[[:digit:]_]x[![:alpha:]]', '1x_ _x2', 'ax1 1xa'],
    ['\uFEFFa\nb\\ ', 'a', 'b'],
    ['a/\n!a/b', 'a/b', 'b'],
    ['*.py\n!src/', 'src/a.py a.py', 'src/a'],
    ['./x/y', 'x/y', 'y'],
  ];
  for (const [patterns, yes, no] of cases) {
    const isMeant = matcher(patternsIn(patterns));
    for (const p of yes.split(' ').filter(Boolean)) assert.equal(isMeant(p), true, `${patterns} means ${p}`);
    for (const p of no.split(' ').filter(Boolean)) assert.equal(isMeant(p), false, `${patterns} does not mean ${p}`);
  }
  assert.equal(matcher(patternsIn('b\\ '))('b '), true);
  const chosen = matcher(['src/', '!src/gen/'], { isChoice: true });
  assert.deepEqual([chosen('src/a.js'), chosen('src/gen/a.js')], [true, false]);
  // A long list of a large repository has to be through soon: it is not ours.
  const start = performance.now();
  const many = matcher(Array.from({ length: 1000 }, (_, i) => (i % 2 ? `*foo${i}*x${i}` : `**/*a*a*a*${i}`)));
  for (let i = 0; i < 20_000; i++) many(`src/part${i % 100}/deep/a-banana-${i}.js`);
  assert.ok(performance.now() - start < 8000, `${performance.now() - start} ms`);
  const started = performance.now();
  assert.equal(matcher([`${'*a'.repeat(60)}*b`, `${'**/a/'.repeat(60)}b`])(`${'a'.repeat(5000)}/${'a/'.repeat(500)}c`), false);
  assert.ok(performance.now() - started < 8000, `${performance.now() - started} ms`); // twice as long when lines are counted
});

test('a file full of keys is through soon, and every one has its line', () => {
  const key = 'AKIAQZ7PLM4XKD9WTRB2';
  const src = `x\n${`a = "${key}"\n\n`.repeat(20_000)}`;
  const start = performance.now();
  const lines = linesWithKeys(src);
  assert.ok(performance.now() - start < 4000, `${performance.now() - start} ms`);
  assert.deepEqual([lines.length, lines[0], lines[1], lines.at(-1)], [20_000, 2, 4, 40_000]);
  const block = ['-----BEGIN RSA PRIVATE', 'KEY-----\n', 'MIIEpAIBAAKCAQEA'.repeat(8), '\n'].join(' ').replace(' \n', '\n');
  if (linesWithKeys(block).length) assert.equal(linesWithKeys(`${block}\n${block}`).length, 2);
});

test('docs/ is the manual, unless it is the program', async () => {
  const classes = (files) => withProject(files, (dir) => scan(dir).files.map((f) => `${f.path} ${f.cls}`));
  const big = 'let a = 1;\n'.repeat(50);
  assert.deepEqual(await classes({ 'docs/theme.js': 'let a = 1;\n', 'src/a.js': big }), ['docs/theme.js 3', 'src/a.js 0']);
  assert.deepEqual(await classes({ 'docs/app.js': big, 'build.js': 'let a = 1;\n' }), ['build.js 0', 'docs/app.js 0']);
});
