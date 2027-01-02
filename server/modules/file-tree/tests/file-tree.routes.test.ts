import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import test from 'node:test';

import express, { type RequestHandler } from 'express';

import { createFileTreeRouter } from '@/modules/file-tree/file-tree.routes.js';
import type { FileTreeServices } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

function createFakeServices(overrides: Partial<FileTreeServices> = {}): FileTreeServices {
  const unexpectedOperation = async (): Promise<never> => {
    throw new Error('Unexpected File Tree service call');
  };

  return {
    browseWorkspace: unexpectedOperation,
    createWorkspaceFolder: unexpectedOperation,
    readTextFile: unexpectedOperation,
    openFile: unexpectedOperation,
    saveTextFile: unexpectedOperation,
    listProjectFiles: unexpectedOperation,
    listProjectDirectory: unexpectedOperation,
    searchProjectFiles: unexpectedOperation,
    createEntry: unexpectedOperation,
    renameEntry: unexpectedOperation,
    deleteEntry: unexpectedOperation,
    storeUploadedFiles: unexpectedOperation,
    ...overrides,
  };
}

const passUploadRequest: RequestHandler = (_request, _response, next) => next();

async function withFileTreeServer(
  services: FileTreeServices,
  run: (baseUrl: string) => Promise<void>,
  user?: Record<string, unknown>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  if (user) {
    // Stands in for the auth middleware, which sets the signed-in account.
    app.use((request, _response, next) => {
      (request as express.Request & { user?: unknown }).user = user;
      next();
    });
  }
  app.use('/api/file-tree', createFileTreeRouter(
    services,
    passUploadRequest,
    { maximumFileSizeMegabytes: 200, maximumFileCount: 20 },
    { error: () => undefined },
  ));

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('project files route uses the File Tree API namespace and forwards the project id', async () => {
  const inputs: Parameters<FileTreeServices['listProjectFiles']>[] = [];
  const services = createFakeServices({
    listProjectFiles: async (...input) => {
      inputs.push(input);
      return [];
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  });

  assert.deepEqual(inputs, [['project-1', { respectGitignore: false }]]);
});

test('project files route requests gitignore filtering when explicitly enabled', async () => {
  const inputs: Parameters<FileTreeServices['listProjectFiles']>[] = [];
  const services = createFakeServices({
    listProjectFiles: async (...input) => {
      inputs.push(input);
      return [];
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/file-tree/projects/project-1/files?respectGitignore=true`,
    );

    assert.equal(response.status, 200);
  });

  assert.deepEqual(inputs, [['project-1', { respectGitignore: true }]]);
});

test('children route lists the project root or the folder asked for', async () => {
  const inputs: Parameters<FileTreeServices['listProjectDirectory']>[] = [];
  const services = createFakeServices({
    listProjectDirectory: async (...input) => {
      inputs.push(input);
      return { entries: [], truncated: false };
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const url = `${baseUrl}/api/file-tree/projects/project-1/files/children`;
    assert.deepEqual(await (await fetch(url)).json(), { entries: [], truncated: false });
    await fetch(`${url}?path=${encodeURIComponent('/work/a b')}`);
  });

  assert.deepEqual(inputs, [['project-1', null], ['project-1', '/work/a b']]);
});

test('search route reads its options and keeps the limit within bounds', async () => {
  const inputs: unknown[] = [];
  const services = createFakeServices({
    searchProjectFiles: async (projectId, { signal, ...options }) => {
      assert.equal(signal?.aborted, false);
      inputs.push([projectId, options]);
      return { entries: [], truncated: false };
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const url = `${baseUrl}/api/file-tree/projects/project-1/files/search`;
    await fetch(`${url}?query=a%2Fb&filesOnly=true&limit=9999`);
    await fetch(`${url}?limit=x`);
  });

  assert.deepEqual(inputs, [
    ['project-1', { query: 'a/b', filesOnly: true, limit: 500 }],
    ['project-1', { query: '', filesOnly: false, limit: 200 }],
  ]);
});

test('create route parses the transport payload before invoking the service', async () => {
  const inputs: Parameters<FileTreeServices['createEntry']>[0][] = [];
  const services = createFakeServices({
    createEntry: async (input) => {
      inputs.push(input);
      return {
        success: true,
        path: '/workspace/project/src/example.ts',
        name: input.name,
        type: input.type,
        message: 'File created successfully',
      };
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        path: '/workspace/project/src',
        type: 'file',
        name: 'example.ts',
      }),
    });

    assert.equal(response.status, 200);
  });

  assert.deepEqual(inputs, [{
    projectId: 'project-1',
    parentPath: '/workspace/project/src',
    type: 'file',
    name: 'example.ts',
  }]);
});

test('create route rejects invalid entry types without calling the service', async () => {
  let createCalled = false;
  const services = createFakeServices({
    createEntry: async () => {
      createCalled = true;
      throw new Error('createEntry should not run for invalid input');
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'link', name: 'example' }),
    });
    const payload = await response.json() as { error: string };

    assert.equal(response.status, 400);
    assert.equal(payload.error, 'Type must be "file" or "directory"');
  });

  assert.equal(createCalled, false);
});

test('upload limits route reports the limits the upload route enforces', async () => {
  await withFileTreeServer(createFakeServices(), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/upload-limits`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { maximumFileSizeMegabytes: 200, maximumFileCount: 20 });
  });
});

// A member may read only inside the shared project; the owner may read the
// workspace (a transcript's temp log, a sibling folder) as before.
test('file reads of a member are confined to the project, and an admin\'s are not', async () => {
  for (const [user, options] of [
    [{ id: 2, role: 'member' }, { confineToProject: true, readAnywhere: false }],
    [{ id: 1, role: 'admin' }, { confineToProject: false, readAnywhere: true }],
    [undefined, { confineToProject: false, readAnywhere: false }],
  ] as const) {
    const textReads: Parameters<FileTreeServices['readTextFile']>[] = [];
    const streamedReads: Parameters<FileTreeServices['openFile']>[] = [];
    const services = createFakeServices({
      readTextFile: async (...input) => {
        textReads.push(input);
        return { content: 'x', path: '/p/a.txt' };
      },
      openFile: async (...input) => {
        streamedReads.push(input);
        return { contentType: 'text/plain', stream: Readable.from(['x']) };
      },
    });

    await withFileTreeServer(services, async (baseUrl) => {
      const text = await fetch(`${baseUrl}/api/file-tree/projects/project-1/file?filePath=a.txt`);
      assert.equal(text.status, 200);
      const content = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files/content?path=a.txt`);
      assert.equal(content.status, 200);
      assert.equal(await content.text(), 'x');
    }, user);

    assert.deepEqual(textReads, [['project-1', 'a.txt', options]]);
    assert.deepEqual(streamedReads, [['project-1', 'a.txt', options]]);
  }
});

test('a read outside the project answers 403', async () => {
  const services = createFakeServices({
    readTextFile: async () => {
      throw new AppError('Path must be under project root', { statusCode: 403, code: 'PATH_OUTSIDE_PROJECT' });
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/file?filePath=${encodeURIComponent('C:/Users/x/.cloudcli/auth.db')}`);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Path must be under project root' });
  }, { id: 2, role: 'member' });
});
