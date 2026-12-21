import Logger from '@/logger';

// AUTO-GENERATED command name table. Maps each Brickadia console command to
// its name across game versions so plugins/omegga can address commands without
// hardcoding a name that changes between releases.
//
// At CL 14349 nearly every console command gained the `br.` prefix (and a
// handful were restructured). Before that, the legacy names were used.
// Minigames were deprecated at CL 14000 and replaced by GameMode commands;
// the legacy Minigames commands still resolve but are no-ops on newer servers.
// At CL 14626 the .brs bricks commands (Bricks.Save/Load/Clear*, World.LoadAdditive)
// were removed in favor of the prefab/world commands; invoking a removed command
// logs a warning ({@link migrateConsoleCommand}).
//
// Resolve the version-correct name with `omegga.Console`, e.g.
// `omegga.Console.Bricks.Clear` -> "Bricks.Clear" or "br.Bricks.Clear".
//
// Where a command is both a value and a namespace (e.g. `br.DrawDebug.Colliders`
// and `br.DrawDebug.Colliders.DrawCOM`), the command itself lives under `$`.

/** CL version at which console commands gained the `br.` prefix. */
const RENAME_VERSION = 14349;

/**
 * CL version at which `Bricks.LoadTemplate` was removed (~EA2). Earliest EA2
 * build observed is CL12960; the command was gone by then.
 */
export const EA2_VERSION = 12960;

/**
 * CL version (~EA3) at which the legacy .brs bricks console commands were
 * removed in favor of prefab (`br.Prefab.*`) and world (`br.World.Clear*`)
 * commands.
 */
export const PREFAB_VERSION = 14626;

/**
 * CL version (EA4) from which the commands added with {@link added} exist.
 * They come from the game's own console completions.
 */
export const EA4_VERSION = 18263;

/** A console command whose name may differ across game versions. */
export class ConsoleCommand {
  /** CL version at which the game removed this command, if it was ever removed. */
  removedAt?: number;

  /** CL version at which the game added this command, if it is known. */
  addedAt?: number;

  /** @param versions [sinceVersion, name] pairs in ascending version order */
  constructor(private readonly versions: readonly [number, string][]) {}

  /** Resolve the command name for a given game CL version. */
  resolve(version: number): string {
    // unknown version (server not started / not detected yet) -> newest name
    if (!version || version < 0)
      return this.versions[this.versions.length - 1][1];
    let name = this.versions[0][1];
    for (const [since, candidate] of this.versions)
      if (version >= since) name = candidate;
    return name;
  }

  /** Mark this command as removed from the game at `version` (fluent). */
  removedIn(version: number): this {
    this.removedAt = version;
    return this;
  }

  /** Mark this command as added to the game at `version` (fluent). */
  addedIn(version: number): this {
    this.addedAt = version;
    return this;
  }

  /**
   * Whether this command doesn't exist yet at the given game version. An
   * unknown version (`<= 0`) is treated as having it, as for
   * {@link isRemovedAt}.
   */
  isMissingAt(version: number): boolean {
    return this.addedAt != null && version > 0 && version < this.addedAt;
  }

  /**
   * Whether this command no longer exists at the given game version. An unknown
   * version (server not started / not detected yet, `<= 0`) is treated as still
   * present so we never warn on commands sent before the version is known.
   */
  isRemovedAt(version: number): boolean {
    return this.removedAt != null && version > 0 && version >= this.removedAt;
  }

  /** every name this command has gone by, across versions */
  get names(): readonly string[] {
    return this.versions.map(([, name]) => name);
  }
}

/** Command renamed with the `br.` prefix at {@link RENAME_VERSION}. */
const c = (legacy: string, current = legacy): ConsoleCommand =>
  new ConsoleCommand(
    legacy === current
      ? [[0, legacy]]
      : [
          [0, legacy],
          [RENAME_VERSION, current],
        ],
  );

/** Command the game added at {@link EA4_VERSION}, under its only name. */
const added = (name: string): ConsoleCommand => c(name).addedIn(EA4_VERSION);

/** Command with explicit per-version names (ascending by version). */
const cv = (versions: [number, string][]): ConsoleCommand =>
  new ConsoleCommand(versions);

/** The raw command table (leaves are version-aware {@link ConsoleCommand}s). */
export const COMMAND_TABLE = {
  Aerodynamics: {
    RestingWakeForceFraction: added('br.Aerodynamics.RestingWakeForceFraction'),
  },
  Bricks: {
    ActuallyReduce: c('Bricks.ActuallyReduce', 'br.Bricks.ActuallyReduce'),
    Bricklet: {
      BakedInstancing: added('br.Bricks.Bricklet.BakedInstancing'),
      BakedRangeTriangles: added('br.Bricks.Bricklet.BakedRangeTriangles'),
      BehindWater: added('br.Bricks.Bricklet.BehindWater'),
      DebugView: added('br.Bricks.Bricklet.DebugView'),
      DepthSort: added('br.Bricks.Bricklet.DepthSort'),
      DetailBoxPixels: added('br.Bricks.Bricklet.DetailBoxPixels'),
      DetailPixelError: added('br.Bricks.Bricklet.DetailPixelError'),
      FrontLayerSplit: added('br.Bricks.Bricklet.FrontLayerSplit'),
      MaxVisibleMeshlets: added('br.Bricks.Bricklet.MaxVisibleMeshlets'),
      Mesh: {
        ShadowLodBias: added('br.Bricks.Bricklet.Mesh.ShadowLodBias'),
        VsmMinTexels: added('br.Bricks.Bricklet.Mesh.VsmMinTexels'),
      },
      MeshletVertices: added('br.Bricks.Bricklet.MeshletVertices'),
      MeshShaders: added('br.Bricks.Bricklet.MeshShaders'),
      Occlusion: added('br.Bricks.Bricklet.Occlusion'),
      RayTracing: {
        $: added('br.Bricks.Bricklet.RayTracing'),
        DetailLevel: added('br.Bricks.Bricklet.RayTracing.DetailLevel'),
        EvictFrames: added('br.Bricks.Bricklet.RayTracing.EvictFrames'),
        HighDetail: added('br.Bricks.Bricklet.RayTracing.HighDetail'),
        MaxBlasPerFrame: added('br.Bricks.Bricklet.RayTracing.MaxBlasPerFrame'),
        MeshletsPerFrame: added(
          'br.Bricks.Bricklet.RayTracing.MeshletsPerFrame',
        ),
        StagingMB: added('br.Bricks.Bricklet.RayTracing.StagingMB'),
      },
      SelectionBevelGlow: added('br.Bricks.Bricklet.SelectionBevelGlow'),
      Shadow: {
        LevelCellSize: added('br.Bricks.Bricklet.Shadow.LevelCellSize'),
        LevelTexelsPerUnit: added(
          'br.Bricks.Bricklet.Shadow.LevelTexelsPerUnit',
        ),
        LocalCache: added('br.Bricks.Bricklet.Shadow.LocalCache'),
        LocalCacheMB: added('br.Bricks.Bricklet.Shadow.LocalCacheMB'),
        LowDetailTexelsPerUnit: added(
          'br.Bricks.Bricklet.Shadow.LowDetailTexelsPerUnit',
        ),
      },
      SharedSectionTriangles: added(
        'br.Bricks.Bricklet.SharedSectionTriangles',
      ),
      ShowStats: added('br.Bricks.Bricklet.ShowStats'),
      StreamedShadowMinTexels: added(
        'br.Bricks.Bricklet.StreamedShadowMinTexels',
      ),
      TerrainShadowCellTexels: added(
        'br.Bricks.Bricklet.TerrainShadowCellTexels',
      ),
      VertexThreads: added('br.Bricks.Bricklet.VertexThreads'),
      Voxel: {
        Hysteresis: added('br.Bricks.Bricklet.Voxel.Hysteresis'),
        MaxPixels: added('br.Bricks.Bricklet.Voxel.MaxPixels'),
        MinTriangleRatio: added('br.Bricks.Bricklet.Voxel.MinTriangleRatio'),
      },
      Voxels: added('br.Bricks.Bricklet.Voxels'),
      Vsm: {
        LowDetailTexelsPerUnit: added(
          'br.Bricks.Bricklet.Vsm.LowDetailTexelsPerUnit',
        ),
        MaxVisibleClusters: added('br.Bricks.Bricklet.Vsm.MaxVisibleClusters'),
        MaxVisibleMeshlets: added('br.Bricks.Bricklet.Vsm.MaxVisibleMeshlets'),
      },
    },
    Clear: c('Bricks.Clear', 'br.Bricks.Clear'),
    // removed at PREFAB_VERSION -> replaced by World.ClearAll / World.ClearRegion
    ClearAll: c('Bricks.ClearAll', 'br.Bricks.ClearAll').removedIn(
      PREFAB_VERSION,
    ),
    ClearRegion: c('Bricks.ClearRegion', 'br.Bricks.ClearRegion').removedIn(
      PREFAB_VERSION,
    ),
    Cluster: {
      BacklogThrottleScale: added('br.Bricks.Cluster.BacklogThrottleScale'),
      BuildLog: added('br.Bricks.Cluster.BuildLog'),
      DeferBehindStructuralBuild: added(
        'br.Bricks.Cluster.DeferBehindStructuralBuild',
      ),
      EnableMergingDynamicGrids: c(
        'Bricks.Cluster.EnableMergingDynamicGrids',
        'br.Bricks.Cluster.EnableMergingDynamicGrids',
      ),
      EnableMergingGlobalGrid: c(
        'Bricks.Cluster.EnableMergingGlobalGrid',
        'br.Bricks.Cluster.EnableMergingGlobalGrid',
      ),
      LargeBrickUnits: added('br.Bricks.Cluster.LargeBrickUnits'),
      MaxClusterHalfExtent: c(
        'Bricks.Cluster.MaxClusterHalfExtent',
        'br.Bricks.Cluster.MaxClusterHalfExtent',
      ),
      MaxClusterWeight: c(
        'Bricks.Cluster.MaxClusterWeight',
        'br.Bricks.Cluster.MaxClusterWeight',
      ),
      MaxConcurrentJobs: added('br.Bricks.Cluster.MaxConcurrentJobs'),
      MaxSplitWeight: c(
        'Bricks.Cluster.MaxSplitWeight',
        'br.Bricks.Cluster.MaxSplitWeight',
      ),
      MinCollapseWeight: c(
        'Bricks.Cluster.MinCollapseWeight',
        'br.Bricks.Cluster.MinCollapseWeight',
      ),
      MinMergeThreshold: c(
        'Bricks.Cluster.MinMergeThreshold',
        'br.Bricks.Cluster.MinMergeThreshold',
      ),
      MinRootHalfExtent: c(
        'Bricks.Cluster.MinRootHalfExtent',
        'br.Bricks.Cluster.MinRootHalfExtent',
      ),
      ThrottledRebuildInterval: added(
        'br.Bricks.Cluster.ThrottledRebuildInterval',
      ),
    },
    ClusterMesh: {
      CardCaching: c(
        'Bricks.ClusterMesh.CardCaching',
        'br.Bricks.ClusterMesh.CardCaching',
      ),
      DrawDistance: c(
        'Bricks.ClusterMesh.DrawDistance',
        'br.Bricks.ClusterMesh.DrawDistance',
      ),
      Hysteresis: c(
        'Bricks.ClusterMesh.Hysteresis',
        'br.Bricks.ClusterMesh.Hysteresis',
      ),
      Lod0KeepBias: c(
        'Bricks.ClusterMesh.Lod0KeepBias',
        'br.Bricks.ClusterMesh.Lod0KeepBias',
      ),
      MaxTransitionsPerFrame: c(
        'Bricks.ClusterMesh.MaxTransitionsPerFrame',
        'br.Bricks.ClusterMesh.MaxTransitionsPerFrame',
      ),
      MemoryBudgetBucketSize: c(
        'Bricks.ClusterMesh.MemoryBudgetBucketSize',
        'br.Bricks.ClusterMesh.MemoryBudgetBucketSize',
      ),
      MemoryBudgetMB: c(
        'Bricks.ClusterMesh.MemoryBudgetMB',
        'br.Bricks.ClusterMesh.MemoryBudgetMB',
      ),
      Residency: c(
        'Bricks.ClusterMesh.Residency',
        'br.Bricks.ClusterMesh.Residency',
      ),
      ResidencyConeHysteresis: c(
        'Bricks.ClusterMesh.ResidencyConeHysteresis',
        'br.Bricks.ClusterMesh.ResidencyConeHysteresis',
      ),
      ResidencyConeMargin: c(
        'Bricks.ClusterMesh.ResidencyConeMargin',
        'br.Bricks.ClusterMesh.ResidencyConeMargin',
      ),
      ResidencyWideFOV: c(
        'Bricks.ClusterMesh.ResidencyWideFOV',
        'br.Bricks.ClusterMesh.ResidencyWideFOV',
      ),
      ResidencyZoomHysteresisKillRate: c(
        'Bricks.ClusterMesh.ResidencyZoomHysteresisKillRate',
        'br.Bricks.ClusterMesh.ResidencyZoomHysteresisKillRate',
      ),
      VerticesPerTask: added('br.Bricks.ClusterMesh.VerticesPerTask'),
    },
    CompareMirrorTables: added('br.Bricks.CompareMirrorTables'),
    DebugSaveFileScreenshots: c(
      'Bricks.DebugSaveFileScreenshots',
      'br.Bricks.DebugSaveFileScreenshots',
    ),
    DisableLoadWiresForLegacySave: c(
      'Bricks.DisableLoadWiresForLegacySave',
      'br.Bricks.DisableLoadWiresForLegacySave',
    ),
    DrawDebugOctree: c('Bricks.DrawDebugOctree', 'br.Bricks.DrawDebugOctree'),
    DrawDistance: added('br.Bricks.DrawDistance'),
    DumpChunkStats: c('Bricks.DumpChunkStats', 'br.Bricks.DumpChunkStats'),
    DumpCoverageStats: c(
      'Bricks.DumpCoverageStats',
      'br.Bricks.DumpCoverageStats',
    ),
    DumpGeometryStats: c(
      'Bricks.DumpGeometryStats',
      'br.Bricks.DumpGeometryStats',
    ),
    DumpGroupStats: c('Bricks.DumpGroupStats', 'br.Bricks.DumpGroupStats'),
    DumpWeldState: added('br.Bricks.DumpWeldState'),
    EnableExtendedSort: c(
      'Bricks.EnableExtendedSort',
      'br.Bricks.EnableExtendedSort',
    ),
    EnableLumenCards: c(
      'Bricks.EnableLumenCards',
      'br.Bricks.EnableLumenCards',
    ),
    ExportModel: c('Bricks.ExportModel', 'br.Bricks.ExportModel'),
    GenerateGates: c('BR.Bricks.GenerateGates'),
    GenerateMathTables: c(
      'Bricks.GenerateMathTables',
      'br.Bricks.GenerateMathTables',
    ),
    GetOctreeStats: c('Bricks.GetOctreeStats', 'br.Bricks.GetOctreeStats'),
    // removed at PREFAB_VERSION -> replaced by Prefab.Load
    Load: c('Bricks.Load', 'br.Bricks.Load').removedIn(PREFAB_VERSION),
    // removed ~EA2 -> replaced by Prefab.GiveToPlayer (loadPrefabOnPlayer)
    LoadTemplate: c('Bricks.LoadTemplate').removedIn(EA2_VERSION),
    LODScreenSizeScale: c(
      'Bricks.LODScreenSizeScale',
      'br.Bricks.LODScreenSizeScale',
    ),
    LogClusterBuildTime: c(
      'Bricks.LogClusterBuildTime',
      'br.Bricks.LogClusterBuildTime',
    ),
    LogStreamSizes: c('Bricks.LogStreamSizes', 'br.Bricks.LogStreamSizes'),
    MaxChunkClusterEntriesPerTick: c(
      'Bricks.MaxChunkClusterEntriesPerTick',
      'br.Bricks.MaxChunkClusterEntriesPerTick',
    ),
    MaxChunkEntries: c('Bricks.MaxChunkEntries', 'br.Bricks.MaxChunkEntries'),
    MaxChunkUpdatesPerTick: c(
      'Bricks.MaxChunkUpdatesPerTick',
      'br.Bricks.MaxChunkUpdatesPerTick',
    ),
    MaxChunkUpdateTimePerTick: c(
      'Bricks.MaxChunkUpdateTimePerTick',
      'br.Bricks.MaxChunkUpdateTimePerTick',
    ),
    MaxClusterResultsToApplyPerTick: c(
      'Bricks.MaxClusterResultsToApplyPerTick',
      'br.Bricks.MaxClusterResultsToApplyPerTick',
    ),
    MaxSubscribed: c('br.MaxSubscribedBricks', 'br.Bricks.MaxSubscribed'),
    OptimizeVertexCache: c(
      'Bricks.OptimizeVertexCache',
      'br.Bricks.OptimizeVertexCache',
    ),
    PrintOctreeLeafStats: c(
      'Bricks.PrintOctreeLeafStats',
      'br.Bricks.PrintOctreeLeafStats',
    ),
    RebuildClusters: c('Bricks.RebuildClusters', 'br.Bricks.RebuildClusters'),
    RebuildMeshes: c('Bricks.RebuildMeshes', 'br.Bricks.RebuildMeshes'),
    // removed at PREFAB_VERSION -> replaced by Prefab.SaveRegion
    Save: c('Bricks.Save', 'br.Bricks.Save').removedIn(PREFAB_VERSION),
    SaveFileCompressionLevel: c(
      'Bricks.SaveFileCompressionLevel',
      'br.Bricks.SaveFileCompressionLevel',
    ),
    SaveFileReadBrickLimit: c(
      'Bricks.SaveFileReadBrickLimit',
      'br.Bricks.SaveFileReadBrickLimit',
    ),
    SaveFileReadComponentInstanceLimit: c(
      'Bricks.SaveFileReadComponentInstanceLimit',
      'br.Bricks.SaveFileReadComponentInstanceLimit',
    ),
    SaveFileReadComponentTypeLimit: c(
      'Bricks.SaveFileReadComponentTypeLimit',
      'br.Bricks.SaveFileReadComponentTypeLimit',
    ),
    SaveFileReadDimensionLimit: c(
      'Bricks.SaveFileReadDimensionLimit',
      'br.Bricks.SaveFileReadDimensionLimit',
    ),
    SaveFileReadOwnerLimit: c(
      'Bricks.SaveFileReadOwnerLimit',
      'br.Bricks.SaveFileReadOwnerLimit',
    ),
    SaveFileReadSizeLimit: c(
      'Bricks.SaveFileReadSizeLimit',
      'br.Bricks.SaveFileReadSizeLimit',
    ),
    // removed at PREFAB_VERSION -> replaced by Prefab.SaveRegion
    SaveRegion: c('Bricks.SaveRegion', 'br.Bricks.SaveRegion').removedIn(
      PREFAB_VERSION,
    ),
    TestZoneTrigger: added('br.Bricks.TestZoneTrigger'),
    TriggerDiag: added('br.Bricks.TriggerDiag'),
    ValidateClusters: added('br.Bricks.ValidateClusters'),
    ValidateMathTables: c(
      'Bricks.ValidateMathTables',
      'br.Bricks.ValidateMathTables',
    ),
    Vehicle: {
      AntiRollScale: c(
        'Bricks.Vehicle.AntiRollScale',
        'br.Bricks.Vehicle.AntiRollScale',
      ),
      ClientFullSim: c(
        'Bricks.Vehicle.ClientFullSim',
        'br.Bricks.Vehicle.ClientFullSim',
      ),
      DebugDraw: c('Bricks.Vehicle.DebugDraw', 'br.Bricks.Vehicle.DebugDraw'),
      DebugLog: added('br.Bricks.Vehicle.DebugLog'),
      LateralStickyLatch: added('br.Bricks.Vehicle.LateralStickyLatch'),
    },
    WheelEngine: {
      VisualiseTurningCircles: c(
        'Bricks.WheelEngine.VisualiseTurningCircles',
        'br.Bricks.WheelEngine.VisualiseTurningCircles',
      ),
    },
    WipeMirrorTables: c(
      'Bricks.WipeMirrorTables',
      'br.Bricks.WipeMirrorTables',
    ),
  },
  BulkTransfer: {
    AbsoluteTimeoutSeconds: added('br.BulkTransfer.AbsoluteTimeoutSeconds'),
    MaxIncomingMB: added('br.BulkTransfer.MaxIncomingMB'),
    MaxOutgoingMB: added('br.BulkTransfer.MaxOutgoingMB'),
    MaxQueuedMB: added('br.BulkTransfer.MaxQueuedMB'),
    MaxQueuedTransfers: added('br.BulkTransfer.MaxQueuedTransfers'),
    StallTimeoutSeconds: added('br.BulkTransfer.StallTimeoutSeconds'),
  },
  Bundle: {
    DownloadMaxBlobMB: added('br.Bundle.DownloadMaxBlobMB'),
    DownloadMaxUncompressedMB: added('br.Bundle.DownloadMaxUncompressedMB'),
    MaxExpectedPrefabUploads: added('br.Bundle.MaxExpectedPrefabUploads'),
    MaxPendingPrefabDownloads: added('br.Bundle.MaxPendingPrefabDownloads'),
    MaxPrefabTransferMB: added('br.Bundle.MaxPrefabTransferMB'),
    MaxQueuedPrefabMB: added('br.Bundle.MaxQueuedPrefabMB'),
    MaxWorldSaveTransferMB: added('br.Bundle.MaxWorldSaveTransferMB'),
    PrefabUploadAuthorizationSeconds: added(
      'br.Bundle.PrefabUploadAuthorizationSeconds',
    ),
  },
  BundleCompressionLevel: c('BR.BundleCompressionLevel'),
  Bundles: {
    AutoCloseDelay: c('Bundles.AutoCloseDelay', 'br.Bundles.AutoCloseDelay'),
    CompactFreeFraction: added('br.Bundles.CompactFreeFraction'),
  },
  Catalog: {
    ClearCache: c('Catalog.ClearCache', 'br.Catalog.ClearCache'),
    HideBlacklisted: c('Catalog.HideBlacklisted', 'br.Catalog.HideBlacklisted'),
  },
  Character: {
    BaseTransitionSlack: added('br.Character.BaseTransitionSlack'),
    EnableAnimURO: added('br.Character.EnableAnimURO'),
    TrustClientBaseTransitions: added(
      'br.Character.TrustClientBaseTransitions',
    ),
  },
  Chat: {
    Broadcast: c('Chat.Broadcast', 'br.Chat.Broadcast'),
    Command: c('Chat.Command', 'br.Chat.Command'),
    MessageForUnknownCommands: c(
      'Chat.MessageForUnknownCommands',
      'br.Chat.MessageForUnknownCommands',
    ),
    StatusMessage: c('Chat.StatusMessage', 'br.Chat.StatusMessage'),
    Whisper: c('Chat.Whisper', 'br.Chat.Whisper'),
  },
  ClearDebugDraws: added('br.ClearDebugDraws'),
  Collision: {
    BatchNarrowPhase: added('br.Collision.BatchNarrowPhase'),
    BoxFastPath: added('br.Collision.BoxFastPath'),
    DualConcave: {
      $: added('br.Collision.DualConcave'),
      ApplyNow: added('br.Collision.DualConcave.ApplyNow'),
      BreakingThreshold: added('br.Collision.DualConcave.BreakingThreshold'),
      Detail: added('br.Collision.DualConcave.Detail'),
      MaxPcmCalls: added('br.Collision.DualConcave.MaxPcmCalls'),
      MaxProxyPenetration: added(
        'br.Collision.DualConcave.MaxProxyPenetration',
      ),
    },
  },
  ComplexityWarning: {
    BrickCount: c(
      'br.BrickCountWarningThreshold',
      'br.ComplexityWarning.BrickCount',
    ),
    FrozenEntityCount: c(
      'br.FrozenEntityCountWarningThreshold',
      'br.ComplexityWarning.FrozenEntityCount',
    ),
    UnfrozenEntityCount: c(
      'br.UnfrozenEntityCountWarningThreshold',
      'br.ComplexityWarning.UnfrozenEntityCount',
    ),
  },
  Content: {
    GenerateLocale: added('br.Content.GenerateLocale'),
    New: added('br.Content.New'),
    Pack: added('br.Content.Pack'),
    Packages: added('br.Content.Packages'),
    Reload: added('br.Content.Reload'),
    Rescan: added('br.Content.Rescan'),
    Unpack: added('br.Content.Unpack'),
  },
  Debug: {
    CauseEnsure: c('CauseEnsure', 'br.Debug.CauseEnsure'),
    CauseHang: c('CauseHang', 'br.Debug.CauseHang'),
    ChangeBundleOwner: c('BR.Debug.ChangeBundleOwner'),
    Crash: c('Crash', 'br.Debug.Crash'),
    ListBundleOwners: c('BR.Debug.ListBundleOwners'),
    TestMarkdown: c('TestMarkdown', 'br.Debug.TestMarkdown'),
    TestMarkup: c('TestMarkup', 'br.Debug.TestMarkup'),
    VehicleThrottle: added('br.Debug.VehicleThrottle'),
  },
  Destruction: {
    BuoyancyScale: added('br.Destruction.BuoyancyScale'),
    ChunkStuds: added('br.Destruction.ChunkStuds'),
    Clear: added('br.Destruction.Clear'),
    Crush: {
      DebugLog: added('br.Destruction.Crush.DebugLog'),
      ImpactSpread: added('br.Destruction.Crush.ImpactSpread'),
      ImpactTime: added('br.Destruction.Crush.ImpactTime'),
      ImpactVelocityScale: added('br.Destruction.Crush.ImpactVelocityScale'),
      Log: added('br.Destruction.Crush.Log'),
    },
    DebugConvertGrids: added('br.Destruction.DebugConvertGrids'),
    DebugConvertVertexBudget: added('br.Destruction.DebugConvertVertexBudget'),
    DebugView: added('br.Destruction.DebugView'),
    DumpGridMaterials: added('br.Destruction.DumpGridMaterials'),
    Floating: {
      CrumbleSpeed: added('br.Destruction.Floating.CrumbleSpeed'),
      ExpandBudget: added('br.Destruction.Floating.ExpandBudget'),
      JobQuantum: added('br.Destruction.Floating.JobQuantum'),
      Log: added('br.Destruction.Floating.Log'),
      ParallelThreshold: added('br.Destruction.Floating.ParallelThreshold'),
      SidewaysVelocity: added('br.Destruction.Floating.SidewaysVelocity'),
      SpinScale: added('br.Destruction.Floating.SpinScale'),
      TerrainGround: added('br.Destruction.Floating.TerrainGround'),
      Test: added('br.Destruction.Floating.Test'),
      TipSpeed: added('br.Destruction.Floating.TipSpeed'),
    },
    FloodBudget: added('br.Destruction.FloodBudget'),
    FullCollisionMinStuds: added('br.Destruction.FullCollisionMinStuds'),
    FullPhysicsMaxStuds: added('br.Destruction.FullPhysicsMaxStuds'),
    GPUGround: {
      $: added('br.Destruction.GPUGround'),
      Friction: added('br.Destruction.GPUGround.Friction'),
      Restitution: added('br.Destruction.GPUGround.Restitution'),
    },
    GPUWorldCollision: {
      EdgeRayStuds: added('br.Destruction.GPUWorldCollision.EdgeRayStuds'),
      MaxActivePieces: added(
        'br.Destruction.GPUWorldCollision.MaxActivePieces',
      ),
      MaxStuds: added('br.Destruction.GPUWorldCollision.MaxStuds'),
      SpawnGrace: added('br.Destruction.GPUWorldCollision.SpawnGrace'),
    },
    HammerBreakAnimation: added('br.Destruction.HammerBreakAnimation'),
    HammerLifetime: added('br.Destruction.HammerLifetime'),
    HammerLifetimeJitter: added('br.Destruction.HammerLifetimeJitter'),
    HammerSpinScale: added('br.Destruction.HammerSpinScale'),
    HammerSpreadSpeed: added('br.Destruction.HammerSpreadSpeed'),
    HammerUpSpeed: added('br.Destruction.HammerUpSpeed'),
    KillBudgetMs: added('br.Destruction.KillBudgetMs'),
    Lifetime: added('br.Destruction.Lifetime'),
    LifetimeJitter: added('br.Destruction.LifetimeJitter'),
    LightPhysicsMaxStuds: added('br.Destruction.LightPhysicsMaxStuds'),
    MaxDepenetrationVelocity: added('br.Destruction.MaxDepenetrationVelocity'),
    MaxFullPhysicsPieces: added('br.Destruction.MaxFullPhysicsPieces'),
    MaxLightPhysicsPieces: added('br.Destruction.MaxLightPhysicsPieces'),
    MaxTipSpin: added('br.Destruction.MaxTipSpin'),
    Occlusion: added('br.Destruction.Occlusion'),
    Physics: added('br.Destruction.Physics'),
    PhysicsMinStuds: added('br.Destruction.PhysicsMinStuds'),
    PhysicsPriorityRefStuds: added('br.Destruction.PhysicsPriorityRefStuds'),
    PhysicsRemovalBudgetMs: added('br.Destruction.PhysicsRemovalBudgetMs'),
    Preset: added('br.Destruction.Preset'),
    ProjectilePush: added('br.Destruction.ProjectilePush'),
    RayTracedCollision: added('br.Destruction.RayTracedCollision'),
    Render: added('br.Destruction.Render'),
    Restitution: added('br.Destruction.Restitution'),
    RestoreBudget: added('br.Destruction.RestoreBudget'),
    Revive: added('br.Destruction.Revive'),
    Set: added('br.Destruction.Set'),
    ShadowMaxCascades: added('br.Destruction.ShadowMaxCascades'),
    ShadowMinTexels: added('br.Destruction.ShadowMinTexels'),
    Shadows: added('br.Destruction.Shadows'),
    SleepThresholdScale: added('br.Destruction.SleepThresholdScale'),
    SolverIterations: added('br.Destruction.SolverIterations'),
    Sound: {
      $: added('br.Destruction.Sound'),
      BackfillMaxPerFrame: added('br.Destruction.Sound.BackfillMaxPerFrame'),
      BackfillMaxVoices: added('br.Destruction.Sound.BackfillMaxVoices'),
      BurstDelayMax: added('br.Destruction.Sound.BurstDelayMax'),
      BurstDelayMin: added('br.Destruction.Sound.BurstDelayMin'),
      BurstGain: added('br.Destruction.Sound.BurstGain'),
      BurstMinVolume: added('br.Destruction.Sound.BurstMinVolume'),
      BurstSprayGain: added('br.Destruction.Sound.BurstSprayGain'),
      BurstSprayPitch: added('br.Destruction.Sound.BurstSprayPitch'),
      CrackGain: added('br.Destruction.Sound.CrackGain'),
      CreakGain: added('br.Destruction.Sound.CreakGain'),
      CreakInterval: added('br.Destruction.Sound.CreakInterval'),
      Debug: added('br.Destruction.Sound.Debug'),
      FallAccentDelay: added('br.Destruction.Sound.FallAccentDelay'),
      FallAccentGain: added('br.Destruction.Sound.FallAccentGain'),
      FallFullSize: added('br.Destruction.Sound.FallFullSize'),
      FallFullSpeed: added('br.Destruction.Sound.FallFullSpeed'),
      FallGain: added('br.Destruction.Sound.FallGain'),
      FallLandFraction: added('br.Destruction.Sound.FallLandFraction'),
      FallLandHold: added('br.Destruction.Sound.FallLandHold'),
      FallLandRelease: added('br.Destruction.Sound.FallLandRelease'),
      FallMinSize: added('br.Destruction.Sound.FallMinSize'),
      FallMinSpeed: added('br.Destruction.Sound.FallMinSpeed'),
      FallRumbleGain: added('br.Destruction.Sound.FallRumbleGain'),
      FallStopRelease: added('br.Destruction.Sound.FallStopRelease'),
      FullVolumeSpeed: added('br.Destruction.Sound.FullVolumeSpeed'),
      Grit: added('br.Destruction.Sound.Grit'),
      HeavyFullEnergy: added('br.Destruction.Sound.HeavyFullEnergy'),
      HeavyGain: added('br.Destruction.Sound.HeavyGain'),
      HeavyHitGain: added('br.Destruction.Sound.HeavyHitGain'),
      HeavyMass: added('br.Destruction.Sound.HeavyMass'),
      HeavyMinEnergy: added('br.Destruction.Sound.HeavyMinEnergy'),
      HeavyMinSize: added('br.Destruction.Sound.HeavyMinSize'),
      HeavyVolume: added('br.Destruction.Sound.HeavyVolume'),
      HeroMass: added('br.Destruction.Sound.HeroMass'),
      HeroVolume: added('br.Destruction.Sound.HeroVolume'),
      MassLoudness: added('br.Destruction.Sound.MassLoudness'),
      MaterialBanks: added('br.Destruction.Sound.MaterialBanks'),
      MaterialPitch: added('br.Destruction.Sound.MaterialPitch'),
      MaxPerFrame: added('br.Destruction.Sound.MaxPerFrame'),
      MaxVoices: added('br.Destruction.Sound.MaxVoices'),
      MinImpactSpeed: added('br.Destruction.Sound.MinImpactSpeed'),
      MultiImpactCooldown: added('br.Destruction.Sound.MultiImpactCooldown'),
      PieceCooldown: added('br.Destruction.Sound.PieceCooldown'),
      PileDensity: added('br.Destruction.Sound.PileDensity'),
      PileGain: added('br.Destruction.Sound.PileGain'),
      PitchJitter: added('br.Destruction.Sound.PitchJitter'),
      ReferenceMass: added('br.Destruction.Sound.ReferenceMass'),
      ReferenceSize: added('br.Destruction.Sound.ReferenceSize'),
      ShatterGain: added('br.Destruction.Sound.ShatterGain'),
      ShatterInterval: added('br.Destruction.Sound.ShatterInterval'),
      SizePitch: added('br.Destruction.Sound.SizePitch'),
      StealGrains: added('br.Destruction.Sound.StealGrains'),
      SubGain: added('br.Destruction.Sound.SubGain'),
      SuppressRadius: added('br.Destruction.Sound.SuppressRadius'),
      SuppressTime: added('br.Destruction.Sound.SuppressTime'),
      TinyGain: added('br.Destruction.Sound.TinyGain'),
      TinyRadius: added('br.Destruction.Sound.TinyRadius'),
      Volume: added('br.Destruction.Sound.Volume'),
    },
    SpawnTornado: added('br.Destruction.SpawnTornado'),
    SplitAnnoyingBricks: added('br.Destruction.SplitAnnoyingBricks'),
    Stats: added('br.Destruction.Stats'),
    StopTornado: added('br.Destruction.StopTornado'),
    Stress: {
      BlastTime: added('br.Destruction.Stress.BlastTime'),
      ColumnFloors: {
        MaxZ: added('br.Destruction.Stress.ColumnFloors.MaxZ'),
        Radius: added('br.Destruction.Stress.ColumnFloors.Radius'),
      },
      Compression: added('br.Destruction.Stress.Compression'),
      Delay: added('br.Destruction.Stress.Delay'),
      DynamicMinBricks: added('br.Destruction.Stress.DynamicMinBricks'),
      ExternalLoads: added('br.Destruction.Stress.ExternalLoads'),
      ImpactCooldown: added('br.Destruction.Stress.ImpactCooldown'),
      ImpactLoad: added('br.Destruction.Stress.ImpactLoad'),
      Log: added('br.Destruction.Stress.Log'),
      LogParts: added('br.Destruction.Stress.LogParts'),
      MaxCells: added('br.Destruction.Stress.MaxCells'),
      MaxWait: added('br.Destruction.Stress.MaxWait'),
      MomentArm: added('br.Destruction.Stress.MomentArm'),
      RestSpeed: added('br.Destruction.Stress.RestSpeed'),
      Shear: added('br.Destruction.Stress.Shear'),
      SupportWindow: added('br.Destruction.Stress.SupportWindow'),
      Tension: added('br.Destruction.Stress.Tension'),
      TipSpeed: added('br.Destruction.Stress.TipSpeed'),
    },
    StructuralField: {
      $: added('br.Destruction.StructuralField'),
      Stats: added('br.Destruction.StructuralField.Stats'),
      Verify: added('br.Destruction.StructuralField.Verify'),
    },
    TinyLifetime: added('br.Destruction.TinyLifetime'),
    TinyLifetimeJitter: added('br.Destruction.TinyLifetimeJitter'),
    Tornado: {
      CoreRadius: added('br.Destruction.Tornado.CoreRadius'),
      ExpandSpeed: added('br.Destruction.Tornado.ExpandSpeed'),
      Height: added('br.Destruction.Tornado.Height'),
      InflowRatio: added('br.Destruction.Tornado.InflowRatio'),
      InflowSpeed: added('br.Destruction.Tornado.InflowSpeed'),
      NoiseFrequency: added('br.Destruction.Tornado.NoiseFrequency'),
      NoiseStrength: added('br.Destruction.Tornado.NoiseStrength'),
      SpawnDelay: added('br.Destruction.Tornado.SpawnDelay'),
      SpinRate: added('br.Destruction.Tornado.SpinRate'),
      StartRadius: added('br.Destruction.Tornado.StartRadius'),
      TangentialSpeed: added('br.Destruction.Tornado.TangentialSpeed'),
      UpdraftSpeed: added('br.Destruction.Tornado.UpdraftSpeed'),
    },
    VelocityScale: added('br.Destruction.VelocityScale'),
    Vsm: {
      LowDetailTexelsPerUnit: added(
        'br.Destruction.Vsm.LowDetailTexelsPerUnit',
      ),
      MaxClusters: added('br.Destruction.Vsm.MaxClusters'),
    },
  },
  DrawDebug: {
    AerodynamicForces: {
      $: added('br.DrawDebug.AerodynamicForces'),
      Scale: added('br.DrawDebug.AerodynamicForces.Scale'),
    },
    BotNav: added('br.DrawDebug.BotNav'),
    Bots: added('br.DrawDebug.Bots'),
    BrickClusters: {
      $: c('BR.DrawDebugBrickClusters', 'br.DrawDebug.BrickClusters'),
      Neighbors: c(
        'BR.DrawDebugBrickClusters.Neighbors',
        'br.DrawDebug.BrickClusters.Neighbors',
      ),
      OctreeBounds: c(
        'BR.DrawDebugBrickClusters.OctreeBounds',
        'br.DrawDebug.BrickClusters.OctreeBounds',
      ),
    },
    BrickClusterSplitTree: c(
      'BR.DrawDebugBrickClusterSplitTree',
      'br.DrawDebug.BrickClusterSplitTree',
    ),
    BrickCoverage: {
      $: added('br.DrawDebug.BrickCoverage'),
      Range: added('br.DrawDebug.BrickCoverage.Range'),
    },
    BrickLumenCards: c(
      'BR.DrawDebugBrickLumenCards',
      'br.DrawDebug.BrickLumenCards',
    ),
    ClientUpdates: c('BR.DrawDebugClientUpdates', 'br.DrawDebug.ClientUpdates'),
    Colliders: {
      $: c('BR.DrawDebugColliders', 'br.DrawDebug.Colliders'),
      DrawCOM: c(
        'BR.DrawDebugColliders.DrawCOM',
        'br.DrawDebug.Colliders.DrawCOM',
      ),
      DrawCustomMass: c(
        'BR.DrawDebugColliders.DrawCustomMass',
        'br.DrawDebug.Colliders.DrawCustomMass',
      ),
    },
    Constraints: c('BR.DrawDebugConstraints', 'br.DrawDebug.Constraints'),
    Crush: added('br.DrawDebug.Crush'),
    CustomEvents: added('br.DrawDebug.CustomEvents'),
    Entities: {
      $: c('BR.DrawDebugEntities', 'br.DrawDebug.Entities'),
      Boxes: c('BR.DrawDebugEntities.Boxes', 'br.DrawDebug.Entities.Boxes'),
      Dots: c('BR.DrawDebugEntities.Dots', 'br.DrawDebug.Entities.Dots'),
    },
    Lights: {
      $: c('BR.DrawDebugLights', 'br.DrawDebug.Lights'),
      RedThreshold: c(
        'BR.DrawDebugLights.RedThreshold',
        'br.DrawDebug.Lights.RedThreshold',
      ),
    },
    Microchips: added('br.DrawDebug.Microchips'),
    NavGrid: {
      $: added('br.DrawDebug.NavGrid'),
      CrosshairRadius: added('br.DrawDebug.NavGrid.CrosshairRadius'),
      Radius: added('br.DrawDebug.NavGrid.Radius'),
    },
    PhysicsReplication: {
      $: added('br.DrawDebug.PhysicsReplication'),
      Snapshots: added('br.DrawDebug.PhysicsReplication.Snapshots'),
      Velocities: added('br.DrawDebug.PhysicsReplication.Velocities'),
    },
    SpawnSources: added('br.DrawDebug.SpawnSources'),
    StructuralField: {
      $: added('br.DrawDebug.StructuralField'),
      Radius: added('br.DrawDebug.StructuralField.Radius'),
    },
    StructuralStress: {
      $: added('br.DrawDebug.StructuralStress'),
      Pin: added('br.DrawDebug.StructuralStress.Pin'),
    },
    Texts: c('BR.DrawDebugTexts', 'br.DrawDebug.Texts'),
  },
  Drops: {
    List: added('br.Drops.List'),
    PickupFlightSeconds: added('br.Drops.PickupFlightSeconds'),
    Scatter: added('br.Drops.Scatter'),
  },
  EnableImgui: c('br.EnableImgui'),
  EOS: {
    AttemptLogin: c('BR.EOS.AttemptLogin'),
    Disable: c('BR.EOS.Disable'),
    SetSocketName: c('BR.EOS.SetSocketName'),
  },
  FreezeDebugDraws: added('br.FreezeDebugDraws'),
  GameMode: {
    ImportAbsoluteTimeoutSeconds: added(
      'br.GameMode.ImportAbsoluteTimeoutSeconds',
    ),
    ImportStallTimeoutSeconds: added('br.GameMode.ImportStallTimeoutSeconds'),
    LegacyImportMaxBytes: added('br.GameMode.LegacyImportMaxBytes'),
  },
  Gpu: {
    ReservedMaxGrowMB: added('br.Gpu.ReservedMaxGrowMB'),
    ReservedShrinkDelaySeconds: added('br.Gpu.ReservedShrinkDelaySeconds'),
  },
  GPUMappedArray: {
    BulkUploadThresholdPercent: added(
      'br.GPUMappedArray.BulkUploadThresholdPercent',
    ),
    MinBlocks: c('BR.GPUMappedArray.MinBlocks'),
    ReservedHeadroomBlocks: c('BR.GPUMappedArray.ReservedHeadroomBlocks'),
  },
  Input: {
    LookStick: {
      Exponent: added('br.Input.LookStick.Exponent'),
      InnerDeadZone: added('br.Input.LookStick.InnerDeadZone'),
      OuterDeadZone: added('br.Input.LookStick.OuterDeadZone'),
      Rate: added('br.Input.LookStick.Rate'),
      YawBoostDelay: added('br.Input.LookStick.YawBoostDelay'),
      YawBoostRampTime: added('br.Input.LookStick.YawBoostRampTime'),
      YawBoostRate: added('br.Input.LookStick.YawBoostRate'),
    },
  },
  Inspector: {
    ShowFloatTest: c('Inspector.ShowFloatTest', 'br.Inspector.ShowFloatTest'),
    ShowGraphics: c('Inspector.ShowGraphics', 'br.Inspector.ShowGraphics'),
  },
  Interview: c('BR.Interview'),
  Inventory: {
    DebugMode: added('br.Inventory.DebugMode'),
    GiveBricks: added('br.Inventory.GiveBricks'),
    SetSlots: added('br.Inventory.SetSlots'),
  },
  Iris: {
    EnableMapDeltaSerialization: c('BR.Iris.EnableMapDeltaSerialization'),
  },
  LagIndicator: {
    MinLatency: c('br.LagIndicatorMinLatency', 'br.LagIndicator.MinLatency'),
    MinTimeSincePacket: c(
      'br.LagIndicatorMinTimeSincePacket',
      'br.LagIndicator.MinTimeSincePacket',
    ),
  },
  Lockstep: {
    Digest: added('br.Lockstep.Digest'),
  },
  Lua: {
    Execute: c('Lua.Execute', 'br.Lua.Execute'),
    ExecuteScript: c('Lua.ExecuteScript', 'br.Lua.ExecuteScript'),
  },
  Minigame: {
    ConvertLegacyToArchive: added('br.Minigame.ConvertLegacyToArchive'),
  },
  Msgpack: {
    Default: {
      MaxContainerBytes: added('br.Msgpack.Default.MaxContainerBytes'),
      MaxContainerSize: c(
        'msgpack.Default.MaxContainerSize',
        'br.Msgpack.Default.MaxContainerSize',
      ),
      MaxDepth: c('msgpack.Default.MaxDepth', 'br.Msgpack.Default.MaxDepth'),
      MaxEnumValueCount: c(
        'msgpack.Default.MaxEnumValueCount',
        'br.Msgpack.Default.MaxEnumValueCount',
      ),
      MaxFieldCount: c(
        'msgpack.Default.MaxFieldCount',
        'br.Msgpack.Default.MaxFieldCount',
      ),
      MaxFieldNameLength: c(
        'msgpack.Default.MaxFieldNameLength',
        'br.Msgpack.Default.MaxFieldNameLength',
      ),
      MaxFlatArraySize: c(
        'msgpack.Default.MaxFlatArraySize',
        'br.Msgpack.Default.MaxFlatArraySize',
      ),
      MaxNameLength: c(
        'msgpack.Default.MaxNameLength',
        'br.Msgpack.Default.MaxNameLength',
      ),
      MaxSchemaNameBytes: added('br.Msgpack.Default.MaxSchemaNameBytes'),
      MaxStringLength: c(
        'msgpack.Default.MaxStringLength',
        'br.Msgpack.Default.MaxStringLength',
      ),
      MaxTypeCount: c(
        'msgpack.Default.MaxTypeCount',
        'br.Msgpack.Default.MaxTypeCount',
      ),
    },
  },
  Nav: {
    DirtyDebounceSeconds: added('br.Nav.DirtyDebounceSeconds'),
    DynamicGridMinNavSizeCm: added('br.Nav.DynamicGridMinNavSizeCm'),
    DynamicGridScanBudget: added('br.Nav.DynamicGridScanBudget'),
    Enabled: added('br.Nav.Enabled'),
    GatherBudgetMs: added('br.Nav.GatherBudgetMs'),
    GenRadius: added('br.Nav.GenRadius'),
    MaxBuildJobs: added('br.Nav.MaxBuildJobs'),
    MaxDirtyDelaySeconds: added('br.Nav.MaxDirtyDelaySeconds'),
    MaxQueryJobs: added('br.Nav.MaxQueryJobs'),
    ObstacleRefreshBudget: added('br.Nav.ObstacleRefreshBudget'),
    RemoveRadius: added('br.Nav.RemoveRadius'),
    SnapshotIntervalSeconds: added('br.Nav.SnapshotIntervalSeconds'),
    Stats: added('br.Nav.Stats'),
  },
  Net: {
    ClientApplyLoadingTargetFrameMs: added(
      'br.Net.ClientApplyLoadingTargetFrameMs',
    ),
    ClientApplyMinMs: added('br.Net.ClientApplyMinMs'),
    ClientApplySpreadSeconds: added('br.Net.ClientApplySpreadSeconds'),
    ClientApplyTargetFrameMs: added('br.Net.ClientApplyTargetFrameMs'),
    ClientHeldLimitMB: added('br.Net.ClientHeldLimitMB'),
    CompressSnapshots: added('br.Net.CompressSnapshots'),
    QueueBudgetBytes: added('br.Net.QueueBudgetBytes'),
    SerializeStats: added('br.Net.SerializeStats'),
    Totals: added('br.Net.Totals'),
  },
  NudgePhysicsObject: c('BR.NudgePhysicsObject'),
  Permissions: {
    GrantRole: c('Permissions.GrantRole', 'br.Permissions.GrantRole'),
    RevokeRole: c('Permissions.RevokeRole', 'br.Permissions.RevokeRole'),
    Save: c('Permissions.Save', 'br.Permissions.Save'),
  },
  Physics: {
    AssemblyRebuildInterval: added('br.Physics.AssemblyRebuildInterval'),
    ExternalForcesEveryIteration: added(
      'br.Physics.ExternalForcesEveryIteration',
    ),
    ForceFreezeDynamicGrids: c('BR.Physics.ForceFreezeDynamicGrids'),
    LogAssemblies: added('br.Physics.LogAssemblies'),
    LogAssemblyMotion: added('br.Physics.LogAssemblyMotion'),
    LogSnapshotChannel: added('br.Physics.LogSnapshotChannel'),
    OneWayDominance: added('br.Physics.OneWayDominance'),
    Pipelined: added('br.Physics.Pipelined'),
    SnapshotBytesPerSecond: added('br.Physics.SnapshotBytesPerSecond'),
    SnapshotChannel: added('br.Physics.SnapshotChannel'),
    SnapshotPositionDeadband: added('br.Physics.SnapshotPositionDeadband'),
    SnapshotRate: added('br.Physics.SnapshotRate'),
    SnapshotRotationDeadband: added('br.Physics.SnapshotRotationDeadband'),
  },
  Placer: {
    LogRowTests: c('br.Placer.LogRowTests'),
  },
  PlayerList: {
    MaxTransferMB: added('br.PlayerList.MaxTransferMB'),
  },
  PlayerParts: {
    UseBricklet: added('br.PlayerParts.UseBricklet'),
    UseFastRender: c('br.PlayerParts.UseFastRender'),
  },
  // prefab commands added at PREFAB_VERSION (replace the removed .brs commands)
  Prefab: {
    GiveToPlayer: c('br.Prefab.GiveToPlayer'),
    Load: c('br.Prefab.Load'),
    SaveRegion: c('br.Prefab.SaveRegion'),
  },
  Preset: {
    MaxPendingLoads: added('br.Preset.MaxPendingLoads'),
    MaxTransferMB: added('br.Preset.MaxTransferMB'),
  },
  Rails: {
    BranchHints: added('br.Rails.BranchHints'),
  },
  RemoteBundle: {
    OwnerDataMaxMB: added('br.RemoteBundle.OwnerDataMaxMB'),
    ResponseMaxQueuedMB: added('br.RemoteBundle.ResponseMaxQueuedMB'),
    ResponseMaxTransferMB: added('br.RemoteBundle.ResponseMaxTransferMB'),
    UploadAuthorizationSeconds: added(
      'br.RemoteBundle.UploadAuthorizationSeconds',
    ),
    UploadMaxBlobMB: added('br.RemoteBundle.UploadMaxBlobMB'),
    UploadMaxIndexMB: added('br.RemoteBundle.UploadMaxIndexMB'),
    UploadMaxTransferMB: added('br.RemoteBundle.UploadMaxTransferMB'),
    UploadMaxUncompressedMB: added('br.RemoteBundle.UploadMaxUncompressedMB'),
  },
  Resizer: {
    LogTests: c('br.Resizer.LogTests'),
  },
  RunHardwareBenchmark: c('BR.RunHardwareBenchmark'),
  Scratch: {
    IdleSeconds: added('br.Scratch.IdleSeconds'),
    KeepWarm: added('br.Scratch.KeepWarm'),
    Status: added('br.Scratch.Status'),
    Trim: added('br.Scratch.Trim'),
    WarmMaxMB: added('br.Scratch.WarmMaxMB'),
  },
  Server: {
    Environment: {
      LoadPreset: c(
        'Server.Environment.LoadPreset',
        'br.Server.Environment.LoadPreset',
      ),
      Reset: c('Server.Environment.Reset', 'br.Server.Environment.Reset'),
      SavePreset: c(
        'Server.Environment.SavePreset',
        'br.Server.Environment.SavePreset',
      ),
    },
    GameMode: {
      EndRound: c('Server.GameMode.EndRound', 'br.Server.GameMode.EndRound'),
      NextRound: c('Server.GameMode.NextRound', 'br.Server.GameMode.NextRound'),
      PrintLeaderboard: c(
        'Server.GameMode.PrintLeaderboard',
        'br.Server.GameMode.PrintLeaderboard',
      ),
      Reset: c('Server.GameMode.Reset', 'br.Server.GameMode.Reset'),
    },
    Minigames: {
      Delete: c('Server.Minigames.Delete'),
      List: c('Server.Minigames.List'),
      LoadPreset: c('Server.Minigames.LoadPreset'),
      NextRound: cv([
        [0, 'Server.Minigames.NextRound'],
        [14000, 'Server.GameMode.NextRound'],
        [14349, 'br.Server.GameMode.NextRound'],
      ]),
      Reset: cv([
        [0, 'Server.Minigames.Reset'],
        [14000, 'Server.GameMode.Reset'],
        [14349, 'br.Server.GameMode.Reset'],
      ]),
      SavePreset: c('Server.Minigames.SavePreset'),
    },
    PlayerPositions: c('Server.PlayerPositions', 'br.Server.PlayerPositions'),
    Players: {
      Damage: c('Server.Players.Damage', 'br.Server.Players.Damage'),
      GiveItem: c('Server.Players.GiveItem', 'br.Server.Players.GiveItem'),
      Kill: c('Server.Players.Kill', 'br.Server.Players.Kill'),
      PrintAllLeaderboardValues: c(
        'Server.Players.PrintAllLeaderboardValues',
        'br.Server.Players.PrintAllLeaderboardValues',
      ),
      PrintLeaderboardValue: c(
        'Server.Players.PrintLeaderboardValue',
        'br.Server.Players.PrintLeaderboardValue',
      ),
      RemoveItem: c(
        'Server.Players.RemoveItem',
        'br.Server.Players.RemoveItem',
      ),
      SetLeaderboardValue: c(
        'Server.Players.SetLeaderboardValue',
        'br.Server.Players.SetLeaderboardValue',
      ),
      SetMinigame: c('Server.Players.SetMinigame'),
      SetTeam: c('Server.Players.SetTeam', 'br.Server.Players.SetTeam'),
    },
    Status: c('Server.Status', 'br.Server.Status'),
    Teams: {
      PrintAllLeaderboardValues: c(
        'Server.Teams.PrintAllLeaderboardValues',
        'br.Server.Teams.PrintAllLeaderboardValues',
      ),
      PrintLeaderboardValue: c(
        'Server.Teams.PrintLeaderboardValue',
        'br.Server.Teams.PrintLeaderboardValue',
      ),
    },
  },
  ShowColorSlots: added('br.ShowColorSlots'),
  Terrain: {
    ApplyPending: added('br.Terrain.ApplyPending'),
    BlastCubes: added('br.Terrain.BlastCubes'),
    BodyTolerance: added('br.Terrain.BodyTolerance'),
    BrickCollision: added('br.Terrain.BrickCollision'),
    CacheSeconds: added('br.Terrain.CacheSeconds'),
    ClearEdits: added('br.Terrain.ClearEdits'),
    Debug: added('br.Terrain.Debug'),
    DebugDraw: added('br.Terrain.DebugDraw'),
    DebugMoveAfter: added('br.Terrain.DebugMoveAfter'),
    DebugMoveDistance: added('br.Terrain.DebugMoveDistance'),
    DebugShots: added('br.Terrain.DebugShots'),
    DebugView: added('br.Terrain.DebugView'),
    DestroyBounded: added('br.Terrain.DestroyBounded'),
    Dig: added('br.Terrain.Dig'),
    EditScripts: added('br.Terrain.EditScripts'),
    Enabled: added('br.Terrain.Enabled'),
    Fill: added('br.Terrain.Fill'),
    FindBiome: added('br.Terrain.FindBiome'),
    Foliage: {
      BlastTest: added('br.Terrain.Foliage.BlastTest'),
      CheckPlacement: added('br.Terrain.Foliage.CheckPlacement'),
      DetailDistance: added('br.Terrain.Foliage.DetailDistance'),
      Distance: added('br.Terrain.Foliage.Distance'),
      Filters: added('br.Terrain.Foliage.Filters'),
      MaterializeByBounds: added('br.Terrain.Foliage.MaterializeByBounds'),
      MaxBuilding: added('br.Terrain.Foliage.MaxBuilding'),
      Reload: added('br.Terrain.Foliage.Reload'),
      Shot: added('br.Terrain.Foliage.Shot'),
    },
    FreezeView: added('br.Terrain.FreezeView'),
    LoadScripts: added('br.Terrain.LoadScripts'),
    LOD0Distribution: added('br.Terrain.LOD0Distribution'),
    LOD0ScreenSize: added('br.Terrain.LOD0ScreenSize'),
    Map: {
      BiomeColors: added('br.Terrain.Map.BiomeColors'),
    },
    MaxIdleBlocks: added('br.Terrain.MaxIdleBlocks'),
    MaxIdleMeshes: added('br.Terrain.MaxIdleMeshes'),
    MaxMeshJobs: added('br.Terrain.MaxMeshJobs'),
    MaxTransactions: added('br.Terrain.MaxTransactions'),
    MemoryBudgetMB: added('br.Terrain.MemoryBudgetMB'),
    MinLod: added('br.Terrain.MinLod'),
    Profile: {
      $: added('br.Terrain.Profile'),
      Report: added('br.Terrain.Profile.Report'),
      Reset: added('br.Terrain.Profile.Reset'),
      Stages: added('br.Terrain.Profile.Stages'),
    },
    Rainbow: added('br.Terrain.Rainbow'),
    Regenerate: added('br.Terrain.Regenerate'),
    ReplicaCommitMaxWait: added('br.Terrain.ReplicaCommitMaxWait'),
    ReplicationSendBudgetMs: added('br.Terrain.ReplicationSendBudgetMs'),
    Script: {
      DumpGraphs: added('br.Terrain.Script.DumpGraphs'),
      ProfileKernels: added('br.Terrain.Script.ProfileKernels'),
    },
    Setting: added('br.Terrain.Setting'),
    Settings: added('br.Terrain.Settings'),
    SmoothScreenSize: added('br.Terrain.SmoothScreenSize'),
    SpawnBounded: added('br.Terrain.SpawnBounded'),
    Wipe: added('br.Terrain.Wipe'),
    ZoomDetailDistance: added('br.Terrain.ZoomDetailDistance'),
  },
  Text: {
    Debug: added('br.Text.Debug'),
    FlushRecoveryFrames: c('br.Text.FlushRecoveryFrames'),
    LogLabelParams: added('br.Text.LogLabelParams'),
    MaxCharsPolledPerFrame: c('br.Text.MaxCharsPolledPerFrame'),
    MaxCharsShapedPerFrame: c('br.Text.MaxCharsShapedPerFrame'),
    Occlusion: added('br.Text.Occlusion'),
  },
  Thumbnails: {
    WipeCache: c('BR.Thumbnails.WipeCache'),
  },
  UI: {
    LogInputTarget: added('br.UI.LogInputTarget'),
  },
  VideoMemory: {
    $: added('br.VideoMemory'),
    Watch: added('br.VideoMemory.Watch'),
    WatchThresholdMiB: added('br.VideoMemory.WatchThresholdMiB'),
  },
  Voice: {
    DebugDecode: c('voice.DebugDecode', 'br.Voice.DebugDecode'),
    SyntheticInput: c('voice.SyntheticInput', 'br.Voice.SyntheticInput'),
    TestJitter: c('voice.TestJitter', 'br.Voice.TestJitter'),
  },
  Weapons: {
    DebugFiringVectors: c(
      'weapons.DebugFiringVectors',
      'br.Weapons.DebugFiringVectors',
    ),
    DebugHitValidation: c(
      'weapons.DebugHitValidation',
      'br.Weapons.DebugHitValidation',
    ),
    EnableHitValidation: c(
      'weapons.EnableHitValidation',
      'br.Weapons.EnableHitValidation',
    ),
    LatencyCompensationDelayMethod: c(
      'weapons.LatencyCompensationDelayMethod',
      'br.Weapons.LatencyCompensationDelayMethod',
    ),
    LatencyCompensationLimit: c(
      'weapons.LatencyCompensationLimit',
      'br.Weapons.LatencyCompensationLimit',
    ),
    LatencyCompensationOffset: c(
      'weapons.LatencyCompensationOffset',
      'br.Weapons.LatencyCompensationOffset',
    ),
    LogExplosions: added('br.Weapons.LogExplosions'),
    ProjectileClientLatencyCompensationEnabled: c(
      'weapons.ProjectileClientLatencyCompensationEnabled',
      'br.Weapons.ProjectileClientLatencyCompensationEnabled',
    ),
    ProjectileLatencyCompensationEnabled: c(
      'weapons.ProjectileLatencyCompensationEnabled',
      'br.Weapons.ProjectileLatencyCompensationEnabled',
    ),
    ProjectilePredictionEnabled: c(
      'weapons.ProjectilePredictionEnabled',
      'br.Weapons.ProjectilePredictionEnabled',
    ),
  },
  WireFuzzer: {
    ClearBreakpoints: c('BR.WireFuzzer.ClearBreakpoints'),
    ComponentsPerTick: c('BR.WireFuzzer.ComponentsPerTick'),
    DisconnectBeforeConnect: c('BR.WireFuzzer.DisconnectBeforeConnect'),
    GatesPerTick: c('BR.WireFuzzer.GatesPerTick'),
    MaxComponents: c('BR.WireFuzzer.MaxComponents'),
    MaxGates: c('BR.WireFuzzer.MaxGates'),
    MaxWires: c('BR.WireFuzzer.MaxWires'),
    ModificationsPerTick: c('BR.WireFuzzer.ModificationsPerTick'),
    RerouteDuplication: c('BR.WireFuzzer.RerouteDuplication'),
    Start: c('BR.WireFuzzer.Start'),
    StartWithSeed: c('BR.WireFuzzer.StartWithSeed'),
    Stop: c('BR.WireFuzzer.Stop'),
    WiresPerTick: c('BR.WireFuzzer.WiresPerTick'),
  },
  WireGraphViz: c('BR.WireGraphViz'),
  WireRenderer: {
    EnablePorts: c('BR.WireRenderer.EnablePorts'),
    EnableWires: c('BR.WireRenderer.EnableWires'),
  },
  World: {
    // added at PREFAB_VERSION (replace the removed Bricks.ClearAll/ClearRegion)
    ClearAll: c('BR.World.ClearAll'),
    ClearRegion: c('BR.World.ClearRegion'),
    CreateEmpty: c('BR.World.CreateEmpty'),
    DeleteRevision: added('br.World.DeleteRevision'),
    ListRevisions: c('BR.World.ListRevisions'),
    Load: c('BR.World.Load'),
    // removed at PREFAB_VERSION -> use Prefab.Load
    LoadAdditive: c('BR.World.LoadAdditive').removedIn(PREFAB_VERSION),
    LoadRevision: c('BR.World.LoadRevision'),
    Save: c('BR.World.Save'),
    SaveAs: c('BR.World.SaveAs'),
  },
  Worlds: {
    ExportLegacyMinigame: added('br.Worlds.ExportLegacyMinigame'),
  },
  WorldSerializer: {
    LogPrefabLoads: c('BR.WorldSerializer.LogPrefabLoads'),
    RedirectLegacyWheelJoints: c(
      'BR.WorldSerializer.RedirectLegacyWheelJoints',
    ),
    WipeOwnershipOnLoad: c('BR.WorldSerializer.WipeOwnershipOnLoad'),
  },
} satisfies CommandTree;

type CommandTree = { [key: string]: ConsoleCommand | CommandTree };

/** Recursively turn a {@link CommandTree} into resolved command-name strings. */
type Resolved<T> = T extends ConsoleCommand
  ? string
  : { [K in keyof T]: Resolved<T[K]> };

/**
 * Version-resolved console command names, nested by namespace.
 * Every leaf is the command string for the running game version.
 */
export type ConsoleCommands = Resolved<typeof COMMAND_TABLE>;

const resolveTree = (tree: CommandTree, version: number): unknown => {
  const out: Record<string, unknown> = {};
  for (const key in tree) {
    const value = tree[key];
    out[key] =
      value instanceof ConsoleCommand
        ? value.resolve(version)
        : resolveTree(value, version);
  }
  return out;
};

/** Build the resolved {@link ConsoleCommands} map for a game CL version. */
export const resolveConsoleCommands = (version: number): ConsoleCommands =>
  resolveTree(COMMAND_TABLE, version) as ConsoleCommands;

// Reverse lookup: every known command name (lowercased, across all versions)
// -> the command. First write wins so canonical commands keep priority over
// the deprecated aliases injected later in the table.
const COMMAND_LOOKUP = new Map<string, ConsoleCommand>();

// removed and not-yet-added command names (lowercased) we've already warned
// about, to avoid spam
const warnedRemovedCommands = new Set<string>();
const indexTree = (tree: CommandTree): void => {
  for (const key in tree) {
    const value = tree[key];
    if (value instanceof ConsoleCommand) {
      for (const name of value.names) {
        const lower = name.toLowerCase();
        if (!COMMAND_LOOKUP.has(lower)) COMMAND_LOOKUP.set(lower, value);
      }
    } else {
      indexTree(value);
    }
  }
};
indexTree(COMMAND_TABLE);

/**
 * Rewrite a console command line so a stale command name resolves to the name
 * the running game version expects. The first word (up to the first space) is
 * matched case-insensitively against every known command name; if it maps to a
 * command whose version-correct name differs, that word is swapped. Lines that
 * don't start with a known command are returned unchanged.
 */
export const migrateConsoleCommand = (
  line: string,
  version: number,
): string => {
  const space = line.indexOf(' ');
  const head = space === -1 ? line : line.slice(0, space);
  const command = COMMAND_LOOKUP.get(head.toLowerCase());
  if (!command) return line;

  // warn (once per command) when a plugin invokes a command the running game
  // version has removed - it will have no effect
  if (
    command.isRemovedAt(version) &&
    !warnedRemovedCommands.has(head.toLowerCase())
  ) {
    warnedRemovedCommands.add(head.toLowerCase());
    Logger.warnp(
      `Console command "${head}" was removed in Brickadia CL${command.removedAt} ` +
        `and will have no effect. Update the plugin using it to the prefab/world equivalent.`,
    );
  }

  // and when it invokes one the running game version doesn't have yet
  if (
    command.isMissingAt(version) &&
    !warnedRemovedCommands.has(head.toLowerCase())
  ) {
    warnedRemovedCommands.add(head.toLowerCase());
    Logger.warnp(
      `Console command "${head}" was added in Brickadia CL${command.addedAt} ` +
        `and will have no effect on this older build.`,
    );
  }

  const resolved = command.resolve(version);
  // already a valid name for this version (console names are case-insensitive)
  if (resolved.toLowerCase() === head.toLowerCase()) return line;
  return space === -1 ? resolved : resolved + line.slice(space);
};
