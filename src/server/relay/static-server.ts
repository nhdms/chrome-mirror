import { createReadStream, existsSync } from 'fs';
import { join, extname } from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

export class StaticServer {
  private rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
  }

  handleRequest(req: IncomingMessage, res: ServerResponse): void {
    let urlPath = req.url || '/';

    // Strip query string
    const queryIndex = urlPath.indexOf('?');
    if (queryIndex >= 0) urlPath = urlPath.substring(0, queryIndex);

    // Default to index.html
    if (urlPath === '/') urlPath = '/index.html';

    const filePath = join(this.rootDir, urlPath);

    // Prevent directory traversal
    if (!filePath.startsWith(this.rootDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (!existsSync(filePath)) {
      // SPA fallback — serve index.html for non-file paths
      const indexPath = join(this.rootDir, 'index.html');
      if (existsSync(indexPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        createReadStream(indexPath).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, { 'Content-Type': contentType });
    createReadStream(filePath).pipe(res);
  }
}
