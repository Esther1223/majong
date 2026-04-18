# Mahjong Sync

這個專案現在是 `Vite + React + Supabase` 的多人同步麻將積分板。

## 功能

- 建立房間 / 加入房間
- 多裝置同步同一個牌局
- 四家名稱、底台、每台幾點、初始點數可設定
- 支援自摸、放槍、流局
- 莊家規則：1 台、連 1 拉 1 = 3 台、連 2 拉 2 = 5 台
- push 到 `main` 後自動部署 GitHub Pages

## 本機環境變數

把 `.env.example` 複製成 `.env.local`，填入：

```bash
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
```

## Supabase 設定

1. 建一個 Supabase project
2. 到 SQL Editor 執行 [supabase/schema.sql](./supabase/schema.sql)
3. 到 `Project Settings > API` 複製 `Project URL` 和 `anon public key`
4. 填進 `.env.local`

## GitHub Pages Secrets / Variables

如果你要讓 GitHub Pages 上線後也能同步，需要在 GitHub repo 設定：

1. `Settings > Secrets and variables > Actions`
2. 新增 repository secrets:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`

## GitHub Actions build env

目前 workflow 還需要把上面兩個值帶進 build。可以在 workflow 的 `Build site` step 補：

```yml
      - name: Build site
        run: npm run build
        env:
          VITE_SUPABASE_URL: ${{ secrets.VITE_SUPABASE_URL }}
          VITE_SUPABASE_ANON_KEY: ${{ secrets.VITE_SUPABASE_ANON_KEY }}
```

## 開發

```bash
npm install
npm run dev
```
## 更新網站
```bash
powershell -ExecutionPolicy Bypass -File .\scripts\deploy-pages.ps1
```