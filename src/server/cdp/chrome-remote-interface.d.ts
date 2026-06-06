declare module 'chrome-remote-interface' {
  namespace CDP {
    interface CDPOptions {
      host?: string;
      port?: number;
      secure?: boolean;
      target?: string;
    }

    interface Client {
      Page: {
        enable(): Promise<void>;
        [key: string]: any;
      };
      Network: {
        enable(params?: Record<string, unknown>): Promise<void>;
        [key: string]: any;
      };
      DOM: any;
      Input: any;
      Target: any;
      Browser: {
        getVersion(): Promise<Record<string, unknown>>;
        [key: string]: any;
      };
      Runtime: any;
      Console: any;
      send(method: string, params?: Record<string, unknown>): Promise<unknown>;
      close(): Promise<void>;
      on(event: string, handler: (...args: any[]) => void): void;
    }
  }

  function CDP(options?: CDP.CDPOptions): Promise<CDP.Client>;

  export default CDP;
}
