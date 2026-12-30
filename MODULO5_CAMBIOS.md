# Módulo 5 — objetivo CAPM de contracción

## Defecto

La versión anterior llamaba a `sklearn.covariance.LedoitWolf`, que contrae hacia una identidad escalada. El manual del proyecto especifica un objetivo estructurado de un factor CAPM. La implementación anterior no cumplía ese contrato.

## Corrección

Se implementó el objetivo de un factor:

\[
F = \beta\beta^\top\sigma_m^2 + \operatorname{diag}(\sigma_{\epsilon_1}^2,\ldots,\sigma_{\epsilon_N}^2)
\]

Y la contracción:

\[
\Omega = \delta F + (1-\delta)S,\quad 0\leq\delta\leq1.
\]

Las betas se estiman contra los retornos del benchmark; la diagonal contiene las varianzas residuales CAPM. La intensidad se estima con un plug-in basado en la variabilidad de los productos cruzados y la distancia de Frobenius entre la matriz muestral y el objetivo. Se limita a `[0, 1]`.

**Precisión metodológica:** es un estimador plug-in para el objetivo CAPM de este proyecto; no es la intensidad cerrada del estimador `sklearn` (cuyo objetivo es distinto). El cálculo trata el objetivo CAPM estimado como fijo al estimar la intensidad, por lo que debe considerarse una aproximación plug-in.

Si se omite `market_returns`, se utiliza como proxy el retorno equiponderado del universo. Para uso real se debe proporcionar la serie del benchmark pertinente. La interfaz previa `fit_transform(returns_df)` sigue funcionando.

## Diagnósticos

- `sample_covariance_`: matriz muestral.
- `target_matrix_`: objetivo CAPM estimado.
- `covariance_matrix_`: matriz contraída.
- `shrinkage_intensity_`: intensidad delta.
- `market_returns_`: serie de mercado utilizada.
- `betas_`: betas estimadas.
- `residual_variances_`: varianzas residuales.
- `n_observations_`: observaciones completas utilizadas.

## Pruebas

`tests/test_mod5_capm_shrinkage.py` verifica la estructura del objetivo CAPM, el proxy equiponderado, el rechazo de series desalineadas y la simetría/semidefinición positiva en el caso de alta dimensión `N > T`.
