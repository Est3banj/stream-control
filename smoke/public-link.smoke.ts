import { expect, test } from '@playwright/test';
import firebaseConfig from '../firebase.json' with { type: 'json' };

test('Hosting rewrites public links to the app before the landing fallback', () => {
  const rewrites = firebaseConfig.hosting.rewrites;
  const publicLink = rewrites.findIndex(({ source }) => source === '/r/**');
  const fallback = rewrites.findIndex(({ source }) => source === '**');

  expect(publicLink).toBeGreaterThanOrEqual(0);
  expect(publicLink).toBeLessThan(fallback);
  expect(rewrites[publicLink].destination).toBe('/app/index.html');
});

for (const { path, token, valid } of [
  { path: '/r/smoke-public-token', token: 'smoke-public-token', valid: true },
  { path: '/app/r/smoke-expired-token', token: 'smoke-expired-token', valid: false },
]) {
  test(`opens ${path} directly and validates its token without signing in`, async ({ page, baseURL }) => {
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());

      if (url.origin !== baseURL) {
        await route.abort();
        return;
      }

      if (!url.pathname.startsWith('/api/')) {
        await route.continue();
        return;
      }

      if (url.pathname !== '/api/validarToken') {
        await route.abort();
        return;
      }

      expect(request.method()).toBe('POST');
      expect(request.headers().authorization).toBeUndefined();
      expect(request.postDataJSON()).toEqual({ data: { token } });
      await route.fulfill({
        json: {
          result: valid
            ? { valido: true, email: 'smoke@example.invalid', proveedor: 'Netflix', casos: [] }
            : { valido: false },
        },
      });
    });

    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(`${baseURL}${path}`);
    await expect(page.getByRole('heading', {
      name: valid ? 'Buscar información' : 'Token inválido',
      exact: true,
    })).toBeVisible();
  });
}
