import type { IAssetManager } from '../interfaces/managers';

export function loadTextureAsset<T>(assets: IAssetManager, url: string): Promise<T> {
    return assets.loadTexture ? assets.loadTexture<T>(url) : assets.load<T>(url);
}
