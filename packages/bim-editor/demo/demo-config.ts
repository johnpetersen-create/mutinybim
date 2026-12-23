/** The dev server's in-process model, or a real model server it points at (docker compose up) with a local sign-in. */
export type DemoConfig =
  | { readonly authority: 'in-process'; readonly firmPartsId?: string; readonly drawingSets?: boolean; readonly linkedModels?: boolean }
  | { readonly authority: 'native'; readonly authorityUrl: string }
  | { readonly authority: 'external'; readonly authorityUrl: string; readonly token: string; readonly userId: string; readonly displayName: string; readonly requireWriteGrant?: boolean }

// A preview proxy may reach the server over loopback even when the browser is remote.
// Linking and drawing sets require a local host name as well as a loopback connection.
export function browserDemoConfig(config: DemoConfig, hostname: string): DemoConfig {
  if (config.authority !== 'in-process' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return config
  return { ...config, linkedModels: false, drawingSets: false }
}
