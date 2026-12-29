# A Meeting of the Minds

A place to write, share, publish and review scientific work without a journal in the middle.

This is step 1 of the prototype: projects, papers, automatic saving and checkpoints, for one person on one computer.
There is no sign-in yet, so the server answers only to the computer it runs on.

## Run it

You need [Node](https://nodejs.org) 22.18 or newer and [git](https://git-scm.com) 2.40 or newer.

```sh
npm install
npm start
```

Then open <http://localhost:4321>. After pulling newer code, run `npm install` and `npm run build` before `npm start`.

`PORT` changes the port, and `DATA` changes the folder that holds your work (normally `data/` in this folder).

## Where your work is

Everything is in the data folder, under `projects/` and `papers/`. **To back up, copy that folder while the server is stopped.**

Each project and each paper is an ordinary git repository. Any git can read one without this program:

```sh
git clone data/papers/paper-xxxxxxxxxxxxxxxx.git my-paper
```

A project's repository holds its notes and files, and a `project.json` with its title and its list of papers. A paper's
repository holds its files, and a `paper.json` with its title and format. Removing something moves it to `data/removed/`.
The repositories use git's newer SHA-256 format, which some hosting sites do not accept.

Your library is under `library/`. The details and notes are in `records.git`, one file for each item. The PDFs and other files
are beside it in `files/`, outside git, named by their SHA-256 hash. None of it goes into a paper's repository except the
references you add to that paper. Those are copied into its `refs.bib`, without your private notes.

Work is saved to the server by itself, a moment after you stop typing, and the foot of the page says so. Until then it is
kept in the browser, so a reload or a lost connection costs nothing. A **checkpoint** is a version you choose to record,
with a comment.

The working files are always based on one checkpoint. You can switch to any other, which replaces the working files with
the ones it holds. Changes that are not in a checkpoint are recorded first, unless you choose to discard them. A new
checkpoint made after switching to an older one starts a branch, and the later checkpoints stay where they were. The title
and a project's list of papers are not affected by switching.

In each repository, `main` is the checkpoint that the working files are based on. Every other line of checkpoints has a
branch named `line-` and the start of its last version. `git clone` brings them all. The automatic saves are under
`refs/working/copy`, which a clone leaves out.

## How it is put together

| Folder    | What it does                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------- |
| `web/`    | Runs in the browser: the desk, the library, the editor, the preview and the copy of unsaved work          |
| `server/` | Runs on Node, with no other packages: keeps the repositories, combines changes, answers the browser       |
| `shared/` | Turns LaTeX and Markdown into a page. The browser uses it now, and published pages will use the same code |

The browser does as much of the work as it can. The server has the last word on what is saved.

When saving, the browser sends the files that changed and the version they started from. If someone saved in between, the
server combines the two. If both changed the same passage, it saves nothing, and the page says so until the author chooses.

The library fills in a reference from its DOI, arXiv number or ISBN. The browser asks [Crossref](https://www.crossref.org) or
[DataCite](https://datacite.org) directly, or [Open Library](https://openlibrary.org) for books, and sends them only that number. PDFs are read in the browser and are not sent to
any of them.

### Adding a screen to the top bar

The buttons are the same on every page, and are put in when the pages are built.

1. Make the page in `web/`, with `<!-- screens -->` inside its `<header id="bar">`, as in `web/home.html`. Its style sheet imports `shared.css`,
   which holds the look of the bar.
2. In `scripts/build.mjs`, add its button to `SCREENS`, the page to `PAGES`, and its script and style sheet to `entryPoints`.
3. In `server/http.ts`, add its address to `SCREENS`.

## Check it

```sh
npm run check          # types
npm test               # the server
npm run test:browser   # the pages, in Chrome
```

The browser tests look for Google Chrome. Set `CHROME` to the path of another Chromium browser to use that.

## Licences

The project's own licence is not chosen yet. Its dependencies are listed in `package.json`, each under its own licence.
