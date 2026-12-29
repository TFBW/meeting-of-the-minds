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

Work is saved to the server by itself, a moment after you stop typing, and the foot of the page says so. Until then it is
kept in the browser, so a reload or a lost connection costs nothing. A **checkpoint** is the version you choose to record:
it goes in the history with your note, and you can go back to it.

In each repository, the checkpoints are the `main` branch, which is what `git clone` copies. The automatic saves are under
`refs/working/copy`.

## How it is put together

| Folder    | What it does                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------- |
| `web/`    | Runs in the browser: the list of projects, the editor, the preview and the copy of unsaved work           |
| `server/` | Runs on Node, with no other packages: keeps the repositories, combines changes, answers the browser       |
| `shared/` | Turns LaTeX and Markdown into a page. The browser uses it now, and published pages will use the same code |

The browser does as much of the work as it can. The server has the last word on what is saved.

When saving, the browser sends the files that changed and the version they started from. If someone saved in between, the
server combines the two. If both changed the same passage, it saves nothing, and the page says so until the author chooses.

## Check it

```sh
npm run check          # types
npm test               # the server
npm run test:browser   # the pages, in Chrome
```

The browser tests look for Google Chrome. Set `CHROME` to the path of another Chromium browser to use that.

## Licences

The project's own licence is not chosen yet. Its dependencies are listed in `package.json`, each under its own licence.
