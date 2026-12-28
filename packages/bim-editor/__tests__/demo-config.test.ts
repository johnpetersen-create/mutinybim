import { browserDemoConfig, type DemoConfig } from '../demo/demo-config'

const local: DemoConfig = { authority: 'in-process', linkedModels: true, drawingSets: true, firmPartsId: 'catalog' }

it.each(['preview.example.org', '192.168.1.4', 'localhost.example.org'])('skips local file requests when opening a model on %s', hostname => {
  expect(browserDemoConfig(local, hostname)).toEqual({ ...local, linkedModels: false, drawingSets: false })
})

it.each(['localhost', '127.0.0.1', '[::1]'])('respects the configured file services on %s', hostname => {
  expect(browserDemoConfig(local, hostname)).toBe(local)
  const disabled: DemoConfig = { authority: 'in-process', linkedModels: false }
  expect(browserDemoConfig(disabled, hostname)).toBe(disabled)
})

it('leaves sign-in and external model servers alone', () => {
  const native: DemoConfig = { authority: 'native', authorityUrl: 'wss://model.example.org' }
  const external: DemoConfig = { ...native, authority: 'external', token: 'test', userId: 'user', displayName: 'User' }
  expect(browserDemoConfig(native, 'preview.example.org')).toBe(native)
  expect(browserDemoConfig(external, 'preview.example.org')).toBe(external)
})
