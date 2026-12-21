# Changelog

## 0.8.2 - 2026-12-21

- Coordinate the Symfony extension with SoPHP and Dev Pack 0.8.2.

## 0.8.1 - 2026-12-08

- Coordinate the Symfony extension with SoPHP and Dev Pack 0.8.1.

## 0.7.0 - 2026-12-04

- Coordinate the Symfony extension with SoPHP and Dev Pack 0.7.0.

## 0.6.0 - 2026-12-02

- Coordinate the Symfony extension with the SoPHP 0.6.0 release.

## 0.5.1 - 2026-12-01

- Coordinate the Symfony extension version with SoPHP and Dev Pack 0.5.1.

## 0.5.0 - 2026-12-01

- Coordinate the Symfony extension version with SoPHP and Dev Pack 0.5.0.

## 0.4.16 - 2026-11-23

- Document installation and Symfony navigation in English and Simplified Chinese.

## 0.4.15 - 2026-11-23

- Recommend SoPHP Dev Pack for installing Symfony, PHP, and Twig support together.

## 0.4.14 - 2026-11-22

- Align with SoPHP Core 0.4.14 and its PHP 8.6 support.

## 0.4.13 - 2026-10-12

- Align with SoPHP Core and Open Source Pack 0.4.13.
- Cancel superseded container-provider work and share current service/event facts without retaining stale snapshots.
- Refresh controller-to-template context generations and discovered open route inputs, including unsaved PHP/configuration edits.
- Keep static route probes bounded and avoid unnecessary parser facts for route-free source files.

## 0.4.12 - 2026-09-27

- Align the standalone Symfony extension with SoPHP Core and Open Source Pack 0.4.12.

## 0.4.11 - 2026-09-27

- Align the standalone Symfony extension with SoPHP Core and Open Source Pack 0.4.11.

## 0.4.10 - 2026-09-27

- Publish the standalone Symfony extension alongside SoPHP Core and Open Source Pack.
- Keep route, service, event, and Controller-to-Twig facts synchronized with unsaved PHP and configuration edits.
- Retain conservative source proof when a route scan, service graph, or Controller context is incomplete.

## 0.4.9 - 2026-09-27

- Accept new unsaved Symfony service configuration snapshots and await current container facts for service Definition.
- Align with the 0.4.9 SoPHP Core and Open Source Pack private Alpha candidate.

## 0.4.8 - 2026-09-27

- Align the Symfony extension version with the 0.4.8 SoPHP Core and Open Source Pack candidate; the Symfony extension still owns framework editor providers.

## 0.4.7 - 2026-09-26

- Align the Symfony extension version with the 0.4.7 SoPHP Core and Open Source Pack candidate.

## 0.4.6 - 2026-09-26

- Include exact value-expression ranges for literal Controller `render()` arrays so SoPHP Core can infer local variable types for TwigPlus.


- Support PHP array-return Symfony service configuration and exact `when@environment` branches through the standalone container provider and editor requests.

- Select complete exact `$container->env() === 'literal'` PHP Configurator `if`/`elseif`/`else` chains, including nested exact guards, and keep service or parameter navigation, completion and Rename aligned with runtime environment changes.

- Select unconditional plus exact-environment Symfony XML service graphs and keep Definition, References, completion and Rename aligned with runtime environment changes.

- Register YAML, XML and PHP Configurator parameter Definition, References, completion and Rename through the standalone Symfony extension, with service, parameter and route Rename fallbacks sharing VS Code's standard F2 flow.

- Make the Winstar runtime provider authoritative when enabled and retain the static provider as source enrichment for runtime-confirmed name/path pairs.

- Own the Symfony YAML/XML/PHP Definition, References and completion providers plus YAML/XML service Rename registration; the core-only extension no longer registers Symfony editor features.

- Enable precise service-id Rename from provider-confirmed YAML and XML declarations or references, with one workspace edit spanning YAML, XML and PHP Configurator files.

- Expose provider-confirmed PHP Configurator files to exact service Definition, References and completion while retaining the standalone Symfony extension as the owner of the configuration graph.

- Reuse the complete static-route snapshot until PHP/YAML, environment, open-document, or provider configuration invalidation instead of starting the provider for every route query.

- Core static-route fallback has been removed; this extension's complete authoritative route provider is now required for Symfony route completion, Definition and References.

- Update the complete Symfony provider set atomically on configuration changes when supported by the core, with a compatible withdraw/register fallback for older plugin API v1 cores.

- Register and package the authoritative Symfony controller-to-template context provider.

- Move authoritative Symfony subscriber, listener and dispatch-candidate discovery into the standalone extension while retaining core PHP identity and EventDispatcher receiver validation.
- Move authoritative Symfony service-container discovery into the standalone extension with bounded project types and open-document snapshots, including deterministic imports, Bundle resources and fresh compiled-container arguments.
- Move authoritative static Symfony route discovery into the standalone extension with bounded open-document snapshots and core fallback on provider failure.
- Add the standalone Symfony extension shell and move ownership of the optional Winstar runtime route provider through PHP Companion plugin API v1.
