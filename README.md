# EXAM OS — クラウド同期版（Supabase / GitHub Pages）

高校受験管理ダッシュボード「EXAM OS」を、**Supabase Auth + Database + Realtime** による
マルチデバイス・リアルタイム同期型に改修したものです。

- ビルド不要（HTML / CSS / JS をそのまま GitHub Pages に置くだけ）
- `@supabase/supabase-js` v2 は CDN から読み込み
- 全パスは相対パス（`./`）なので、`https://<user>.github.io/<repo>/` 配下でもそのまま動作
- 無料枠（Supabase Free / GitHub Pages）で運用可能

## ファイル構成

```
exam-os/
├── index.html            # 画面（ログイン画面・ヘッダーのアカウント/同期インジケーターを追加）
├── styles.css            # 既存のSFダークブルーデザイン + クラウド同期UIの追加スタイル
├── app.js                # 既存の受験管理機能 + 認証・同期・オフラインキュー・データ移行
├── config.js             # Supabase URL / anon key の設定（プレースホルダー入り）
├── supabase/
│   └── schema.sql        # テーブル・トリガー・インデックス・RLS・Realtime 設定
└── README.md             # このファイル
```

---

## 1. Supabase プロジェクトの作成

1. <https://supabase.com/> でアカウントを作成し、**New project** を押す。
2. Project name（例: `exam-os`）、Database Password、Region（例: `Northeast Asia (Tokyo)`）を選んで作成。
3. 無料プラン（Free）で開始して問題ありません。

## 2. データベースのセットアップ（SQL 実行）

1. Supabase ダッシュボード左メニューの **SQL Editor** → **New query** を開く。
2. [`supabase/schema.sql`](./supabase/schema.sql) の内容をすべて貼り付けて **Run**。
3. 作成されるもの:
   - テーブル: `events` / `tasks` / `sessions` / `exams` / `schools` / `weaknesses` / `settings`
   - `updated_at` をサーバー時刻で更新するトリガー・インデックス
   - 全テーブルの **Row Level Security（RLS）有効化** と「自分の行だけ」ポリシー
   - `authenticated` への権限付与・`anon` からの権限剥奪
   - **Realtime publication**（`supabase_realtime`）への全テーブル登録と `replica identity full`
4. （任意）ファイル末尾の確認用クエリを実行すると、RLS 有効・ポリシー・Realtime 登録を確認できます。
5. 何度実行しても安全（`if not exists` / `drop policy if exists`）です。

> **重要**: Service Role Key（`service_role`）は絶対にフロントエンド（`config.js`）へ入れないでください。
> フロントエンドに置くのは **anon public** キーだけです。アクセス制御は RLS が行います。

## 3. Authentication の設定

### 3-1. Email プロバイダ

左メニュー **Authentication → Providers → Email** が有効（Enabled）であることを確認します。

- **Confirm email** を ON にすると、新規登録時に確認メールが届き、リンクを開くまでログインできません（推奨）。
- OFF にすると登録直後にそのままログインできます（すぐ試したい場合）。
- どちらでも本アプリは動作します（OFF の場合は `signUp` がそのままセッションを返します）。

### 3-2. URL Configuration（リダイレクト URL）

左メニュー **Authentication → URL Configuration** を開き、次を設定します。

| 項目 | 設定例 |
| --- | --- |
| **Site URL** | `https://<GitHubユーザー名>.github.io/<リポジトリ名>/` |
| **Redirect URLs**（複数追加可） | `https://<GitHubユーザー名>.github.io/<リポジトリ名>/` |
| | `https://<GitHubユーザー名>.github.io/<リポジトリ名>/**` |
| | `http://localhost:8000/`（ローカルで試す場合） |

- パスワード再設定メール（`resetPasswordForEmail`）と新規登録確認メールは、
  この Redirect URLs に登録された URL にだけリダイレクトされます。
- 末尾の `/` まで含めて登録してください。リポジトリをサブパス（`/exam-os/` など）に置く場合は、
  Site URL・Redirect URLs ともサブパス付きで登録します。
- 本アプリはリダイレクト先として「現在開いているページの URL（`location.origin + location.pathname`）」を送ります。

### 3-3. メール送信について（無料枠）

- Supabase 標準のメール送信はレート制限が厳しめです（無料枠では短時間に複数通送れないことがあります）。
- 「Email rate limit exceeded」「For security purposes, you can only request this after …」と出た場合は、
  しばらく待ってから再試行してください。
- 本番で安定させたい場合は **Authentication → Emails → SMTP Settings** で独自 SMTP を設定できます。

## 4. `config.js` に Supabase の情報を設定

Supabase ダッシュボード **Project Settings（歯車）→ API** から次の2つをコピーし、
[`config.js`](./config.js) を書き換えます。

```js
window.EXAM_OS_CONFIG = {
  SUPABASE_URL: 'https://xxxxxxxxxxxx.supabase.co', // Project URL
  SUPABASE_ANON_KEY: 'eyJhbGciOi...'                // anon public キー
};
```

- 設定が未完了のまま開くと、画面に「未設定」と表示され、ログイン画面に案内メッセージが出ます。
- **service_role キーは絶対に入れないでください。**

## 5. GitHub Pages へ公開

1. GitHub で新しいリポジトリを作成（例: `exam-os`）。
2. `exam-os/` の中身（index.html / styles.css / app.js / config.js / README.md / supabase/）を push する。

   ```bash
   cd exam-os
   git init
   git add .
   git commit -m "EXAM OS cloud sync version"
   git branch -M main
   git remote add origin https://github.com/<user>/<repo>.git
   git push -u origin main
   ```

3. GitHub のリポジトリ → **Settings → Pages** → **Build and deployment**
   - Source: **Deploy from a branch**
   - Branch: **main** / **/ (root)** → **Save**
4. 数十秒〜数分後、`https://<user>.github.io/<repo>/` で公開されます。
5. 上の「3-2. URL Configuration」の URL が公開 URL と一致していることを確認してください。

### ローカルで試す場合

```bash
cd exam-os
python3 -m http.server 8000
# ブラウザで http://localhost:8000/ を開く
```

（`file://` で直接開くと Supabase のリダイレクト URL と一致しないため、簡易サーバー経由で開いてください。）

---

## 6. 使い方

### アカウント

- **新規登録**: ログイン画面の「新規登録はこちら」→ メールアドレスとパスワード（6文字以上）で作成。
  Confirm email が ON の場合は届いた確認メールのリンクを開きます。
- **ログイン**: メールアドレス + パスワード。ログイン状態は端末に保存され、次回アクセス時は自動で復元されます。
- **ログアウト**: 右上のアカウントボタン（メールアドレスのアイコン）→ アカウント設定 → ログアウト。
- **パスワード再設定**: ログイン画面の「パスワードを忘れた方」→ メールアドレスを入力してリセットメール送信。
  メール内のリンクを開くとリカバリートークンを検知し、「新しいパスワードを設定」画面が表示されます。
- **パスワード変更（ログイン中）**: アカウント設定 → 新しいパスワードを入力して変更。

### 同期のしくみ

- データは **レコード単位**（1件＝1行）で Supabase のテーブルに保存されます。
  単一の巨大JSONを上書きする方式ではないため、ある端末の予定追加が別端末のタスクや他の予定を消すことはありません。
- 変更は即座にローカル画面へ反映（楽観的更新）し、クラウドへ `upsert`（新規/更新の自動判別）または `delete` を送ります。
- 別端末からの変更は **Supabase Realtime（`postgres_changes`）** で受信し、自動で画面に反映されます。
- ウィンドウのフォーカス復帰時・タブ表示復帰時・オンライン復帰時にも自動で再同期します。
- ヘッダーの同期インジケーターをクリックすると**手動で今すぐ同期**できます。

#### 同期インジケーターの状態

| 表示 | 意味 |
| --- | --- |
| `同期済み` | クラウドと一致（最終同期時刻をツールチップに表示） |
| `同期中…` | 送信・取得中 |
| `同期エラー(n)` | 通信エラー等で保存に失敗。未送信 `n` 件は端末に保持され、クリックで再同期可能 |
| `オフライン(n)` | 圏外・オフライン。操作は端末に保存され、オンライン復帰時に自動送信 |
| `未設定` | `config.js` がプレースホルダーのまま |

#### オフライン対応

- 端末ごとにローカルキャッシュと未送信キューを `localStorage` に保持します（ユーザーIDごとに分離）。
- オフライン中の追加・編集・削除も画面に反映され、キューに積まれます。
- オンライン復帰時（`online` イベント）やフォーカス復帰時に自動で順次送信します。手動再同期も可能です。
- 同じレコードへの連続編集は送信前に最新の1件へまとめられます（キュー内で自動的に合流）。
- 保存失敗時はトースト通知とインジケーター（赤）で明確に表示し、未送信分は失われません。

#### 競合時の扱い

- 各レコードは `updated_at`（サーバー時刻トリガーで必ず更新）を持ち、
  受信・再取得時はレコード単位で `updated_at` が新しい方を採用します（Last-Write-Wins）。
- 未送信のローカル変更があるレコードは、送信完了までリモートの変更で上書きされません。
- 未送信キューにあるレコードは再取得マージ時も保持されます。

### 既存データの移行（`localStorage` → クラウド）

旧 EXAM OS で端末に保存されていたデータ（`localStorage` キー `exam-os-data-v1`）を、
新しいクラウドアカウントへ移行できます。

1. ログイン後、ダッシュボード上部のバナー「この端末に旧EXAM OSのローカルデータがあります」から
   **クラウドへ移行** を押す、またはアカウント設定 → **データ移行画面を開く**。
2. 確認画面に種別ごとの件数（予定 / タスク / 学習記録 / 模試 / 志望校 / 弱点メモ）と入試日が表示されます。
3. **クラウドへ移行する** を押すと、レコードをクラウドへ送信します。
   - 既定では「クラウドに同じIDのデータが既にある場合は上書きしない（不足分のみ追加）」。
   - チェックボックスを ON にすると、同じIDの既存クラウドデータもこの端末の内容で上書きします。
4. 移行完了後、**クラウドから再取得して** 旧データ件数とクラウド件数を並べて表示し、状態（✓ 確認OK / ⚠ 不足）を確認できます。
   「↻ 再確認」で何度でも再検証できます。
5. **旧データ（`exam-os-data-v1`）は読み取り専用で、移行しても削除・変更しません。** 旧アプリに戻ってもデータは残っています。

### 使用する `localStorage` キー

| キー | 用途 | 書き込み |
| --- | --- | --- |
| `exam-os-data-v1` | 旧EXAM OSのデータ（移行元） | **しない（読み取り専用）** |
| `exam-os-cache-v1:<userId>` | クラウドデータのローカルキャッシュ / 最終同期時刻 | する |
| `exam-os-queue-v1:<userId>` | 未送信キュー | する |
| `exam-os-migrated-v1:<userId>` | 移行完了マーカー | する |
| `exam-os-migration-dismissed-v1:<userId>` | 移行バナーの「あとで」 | する |

ログアウト時は、そのユーザーのキャッシュと未送信キューを削除します（未送信がある場合は確認ダイアログを表示）。

---

## 7. データベース設計（概要）

| テーブル | 内容 | 主なカラム |
| --- | --- | --- |
| `events` | カレンダーの予定 | id, title, date, time, category, memo, source_school_id |
| `tasks` | 学習タスク | id, title, subject, minutes, date, done |
| `sessions` | 勉強時間の記録 | id, date, subject, title, minutes |
| `exams` | 模試の点数・偏差値 | id, title, date, deviation, scores(jsonb), memo |
| `schools` | 志望校情報 | id, name, type, location, deviation, current, exam_date, status, memo |
| `weaknesses` | 苦手単元・メモ | id, title, subject, memo, date |
| `settings` | 受験設定（入試日） | user_id(PK), exam_date |

- すべてのテーブルに `user_id uuid references auth.users(id)` と `updated_at timestamptz` があります。
- `settings` 以外の主キーは `(user_id, id)`。クライアントは `upsert(..., { onConflict: 'user_id,id' })` で送ります。
- セキュリティ: 全テーブルで RLS 有効。`auth.uid() = user_id` の行のみ操作可能。`anon` ロールからは権限を剥奪。

## 8. トラブルシューティング

| 症状 | 確認ポイント |
| --- | --- |
| 「Supabaseが未設定です」と出る | `config.js` の `SUPABASE_URL` / `SUPABASE_ANON_KEY` がプレースホルダーのまま。Project Settings → API の値に置き換える |
| リセットメールのリンクを開いても「リンクが無効か期限切れ」 | Authentication → URL Configuration の Redirect URLs に公開URLが登録されているか／リンクの有効期限（既定1時間）切れていないか |
| 確認メールが届かない | 迷惑メールフォルダを確認。無料枠の送信レート制限に引っかかっていないか。Confirm email を OFF にすれば確認なしで登録可能 |
| 「メールアドレスまたはパスワードが正しくありません」 | 入力ミス／未登録。新規登録からやり直す |
| 別端末に反映されない | ヘッダーの同期インジケーターで「同期済み」か確認。クリックで手動同期。両端末が同じアカウント（メールアドレス）でログインしているか確認 |
| 保存に失敗する（同期エラー） | 通信状況を確認。未送信キューは保持されているので、オンライン復帰後またはインジケーターのクリックで再同期 |
| リアルタイム反映が遅い/来ない | `schema.sql` の Realtime publication 設定が実行されているか確認（`pg_publication_tables` で確認）。反映されない場合もフォーカス復帰時・手動同期で最新化されます |
| SQL実行時に `must be owner of table` 等のエラー | Supabase の SQL Editor でプロジェクトの所有者（postgres ロール）として実行する |
| GitHub Pages で 404 | リポジトリの Settings → Pages の Branch 設定と公開URLのパス（`/exam-os/` 等）を確認。`config.js` のファイル名・配置を確認 |

## 9. 制限・注意

- Supabase 無料枠には、DB容量（500MB 程度）、同時接続数、Realtime のメッセージ数、認証メール送信数の上限があります。
  個人の受験管理用途では十分ですが、多数端末・大人数での利用は有料プランを検討してください。
- 同時に同じレコードを別端末で編集した場合は、最後に送信された変更が優先されます（レコード単位の Last-Write-Wins）。
  他のレコード（別の予定・タスク等）が巻き込まれて消えることはありません。
- 実 Supabase プロジェクトでの疎通確認は、`config.js` に実際の URL / anon key を入力した環境で行ってください。
