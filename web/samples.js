// The sample project: one set of references, one figure and one diagram, used by a LaTeX paper and a Markdown note.
export const SAMPLES = [
  {
    name: 'paper.tex',
    text: String.raw`\documentclass{article}
\usepackage{amsmath,amsthm,graphicx,booktabs,tikz}

% Your own shortcuts work in the preview too.
\newcommand{\dd}[2]{\frac{\mathrm{d}#1}{\mathrm{d}#2}}
\newtheorem{proposition}{Proposition}

\title{How a yeast culture fills its flask}
\author{A. Author \and B. Author}
\date{Sample paper}

\begin{document}
\maketitle

\begin{abstract}
A growing yeast culture speeds up, slows down and then stops. We fit the
logistic equation to measurements published in 1913 and recover the size at
which growth stops.
\end{abstract}

\section{Introduction}\label{sec:intro}

A population with unlimited food grows by a fixed proportion in each unit of
time. Verhulst proposed a correction for limited resources \cite{verhulst1838}.
We test it on hourly measurements of yeast by Carlson \cite{carlson1913}, which
Pearl later used as a standard example \cite{pearl1927}. Section~\ref{sec:model}
states the model and Section~\ref{sec:fit} fits it.

\section{The model}\label{sec:model}

Let $N(t)$ be the amount of yeast at time $t$, let $r$ be the growth rate, and
let $K$ be the largest amount the flask can support. The logistic equation is
\begin{equation}\label{eq:logistic}
  \dd{N}{t} = rN\left(1 - \frac{N}{K}\right).
\end{equation}

\begin{proposition}[Closed form]\label{prop:closed}
If $0 < N(0) < K$, the solution of \eqref{eq:logistic} is
\begin{equation}\label{eq:solution}
  N(t) = \frac{K}{1 + e^{-r(t - t_0)}},
\end{equation}
where $t_0$ is the time at which $N = K/2$.
\end{proposition}

\begin{proof}
Differentiate \eqref{eq:solution} and use $1 - N/K = e^{-r(t-t_0)}N/K$:
\begin{align}
  \dd{N}{t} &= \frac{K r e^{-r(t-t_0)}}{\left(1 + e^{-r(t-t_0)}\right)^2} \notag\\
            &= rN\left(1 - \frac{N}{K}\right). \label{eq:check}
\end{align}
\end{proof}

\section{Fitting the measurements}\label{sec:fit}

Figure~\ref{fig:growth} shows the 19 measurements and the least-squares fit.
The steps are drawn in Figure~\ref{fig:steps}.\footnote{That diagram is a
Mermaid file, \texttt{steps.mmd}. The Markdown note uses the same file.}

\begin{figure}[t]
  \centering
  \includegraphics[width=0.85\linewidth]{growth.svg}
  \caption{Yeast in a culture over 18 hours (dots) and the fitted curve. The
  dashed line is $K$.}
  \label{fig:growth}
\end{figure}

\begin{table}[t]
  \centering
  \caption{Fitted values, with standard errors.}
  \label{tab:fit}
  \begin{tabular}{lrr}
    \toprule
    Quantity & Estimate & Standard error \\
    \midrule
    Limit $K$ & 663.0 & 1.7 \\
    Growth rate $r$ (per hour) & 0.547 & 0.006 \\
    Half-way time $t_0$ (hours) & 7.81 & 0.02 \\
    \bottomrule
  \end{tabular}
\end{table}

The estimates are in Table~\ref{tab:fit}. No measurement lies more than 7.5
units from the curve.

\begin{figure}[t]
  \includegraphics{steps.mmd}
  \caption{From measurements to estimates.}
  \label{fig:steps}
\end{figure}

\section{Outside the light preview}

The passage below draws with TikZ, which needs the full LaTeX engine. The
preview shows its source and carries on.

\begin{tikzpicture}
  \draw[->] (0,0) -- (4,0) node[right] {$t$};
  \draw[->] (0,0) -- (0,3) node[above] {$N$};
\end{tikzpicture}

\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`,
  },
  {
    name: 'note.md',
    text: String.raw`---
title: Notes on the yeast fit
authors: A. Author, B. Author
date: Sample note
---

This note is written in Markdown. It uses the same reference list, figure and diagram as the paper.

# What we fitted

The logistic equation has three unknowns, $r$, $K$ and $t_0$:

$$
\frac{\mathrm{d}N}{\mathrm{d}t} = rN\left(1 - \frac{N}{K}\right)
$$ (eq-logistic)

The data are hourly measurements from 1913 [@carlson1913], and @pearl1927 made them well known.[^why]

[^why]: They remain a common classroom example of logistic growth.

(sec-result)=
# What came out

:::{figure} growth.svg
:name: fig-growth
Measurements (dots) and the curve fitted with [](#eq-logistic).
:::

| Quantity | Estimate |
| :-- | --: |
| Limit $K$ | 663.0 |
| Growth rate $r$ | 0.547 per hour |

[](#fig-growth) shows a close fit. **Three things to check next:**

- [x] Refit with the first two hours left out
- [ ] Compare with a Gompertz curve
- [ ] Ask whether the errors are independent

:::{prf:definition} Half-way time
:label: def-half
The time $t_0$ at which $N = K/2$.
:::

# The steps

Diagrams can be typed straight into a note:

${'```'}mermaid
flowchart LR
  A[Hypothesis] --> B{Fits the data?}
  B -- yes --> C[Write it up]
  B -- no --> A
${'```'}

The paper's own diagram lives in a file, so it can be reused:

![Steps from measurement to estimate](steps.mmd)
`,
  },
  {
    name: 'refs.bib',
    text: String.raw`@article{verhulst1838,
  author  = {Verhulst, Pierre-Fran{\c{c}}ois},
  title   = {Notice sur la loi que la population suit dans son accroissement},
  journal = {Correspondance math{\'e}matique et physique},
  volume  = {10},
  pages   = {113--121},
  year    = {1838}
}

@article{carlson1913,
  author  = {Carlson, Tor},
  title   = {{\"U}ber Geschwindigkeit und Gr{\"o}sse der Hefevermehrung in W{\"u}rze},
  journal = {Biochemische Zeitschrift},
  volume  = {57},
  pages   = {313--334},
  year    = {1913}
}

@article{pearl1927,
  author  = {Pearl, Raymond},
  title   = {The growth of populations},
  journal = {The Quarterly Review of Biology},
  volume  = {2},
  number  = {4},
  pages   = {532--548},
  year    = {1927}
}
`,
  },
  {
    name: 'steps.mmd',
    text: `flowchart LR
  A[19 hourly measurements] --> B[Choose the logistic model]
  B --> C[Least-squares fit]
  C --> D[K, r and t0]
  C --> E[Check the largest error]
`,
  },
  { name: 'growth.svg', from: 'growth.svg' },
];
